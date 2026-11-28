import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import express from 'express';
import { buildReservationDateIndex } from '../src/utils/reservationIndex';
import { fuzzySearchReservations } from '../src/utils/fuzzySearch';
import { summarizeConflicts } from '../src/utils/conflictSummary';
import { computeAllRoomsDaySummary, getEnabledSpaces } from '../src/utils/spaceAvailability';
import { getAgendaPeriodCountFromIndex } from '../src/utils/agendaPeriod';
import { buildApplicantSummaries } from '../src/services/applicantDirectoryService';
import { calculateReservationsHash } from '../src/services/reservationService';
import { validateReservationWithZod } from '../src/schemas/reservationSchema';
import { generateDailySchedulePdf } from '../src/utils/dailySchedulePdf';
import { registerDataApi } from '../server/dataApi';
import type { Reservation, SpaceInfo } from '../src/types';

const SCALES = [100, 500, 1000, 5000, 10000] as const;

const SPACES: SpaceInfo[] = Array.from({ length: 14 }, (_, i) => ({
  id: `sp-${i}`,
  name: i === 0 ? 'GIMNASIO' : i === 1 ? 'AUDITORIO' : `SALA ${i}`,
  activo: true,
  description: `Espacio comunitario ${i}`,
  category: 'General',
  iconName: 'Layers',
  color: '#0284c7',
}));

function buildDataset(count: number): Reservation[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `stress-${i}`,
    fecha: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}`,
    horaInicio: `${String(8 + (i % 12)).padStart(2, '0')}:00`,
    horaFin: `${String(9 + (i % 12)).padStart(2, '0')}:00`,
    espacio:
      i === 0
        ? 'SALA 2 / SALA 3'
        : i % 5 === 0
          ? 'AUDITORIO'
          : i % 4 === 0
            ? 'GIMNASIO'
            : `SALA ${2 + (i % 10)}`,
    responsable: i === count - 1 ? 'Gonzalo González Especial' : `Vecino González ${i}`,
    rut: `${10 + (i % 15)}.${100 + (i % 800)}.${100 + (i % 800)}-K`,
    descripcion: `Taller comunitario ${i}`,
    tipoActividad: i % 3 === 0 ? 'Préstamo' : i % 3 === 1 ? 'Ensayo' : 'Taller',
    actividadRecurrente: 'No',
    estado: 'activa',
  }));
}

async function bench(name: string, count: number, runs: number, fn: () => unknown | Promise<unknown>) {
  for (let w = 0; w < 2; w++) await fn();
  const times: number[] = [];
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p50 = Number(times[Math.floor(times.length * 0.5)].toFixed(2));
  const p95 = Number(times[Math.min(times.length - 1, Math.floor(times.length * 0.95))].toFixed(2));
  return { name, count, p50Ms: p50, p95Ms: p95 };
}

async function runStress() {
  const results: any[] = [];
  const enabledSpaces = getEnabledSpaces(SPACES);

  for (const count of SCALES) {
    const data = buildDataset(count);
    const index = buildReservationDateIndex(data);
    const dayBucket = index.get('2026-10-05') || [];
    const targetDate = new Date('2026-10-05T12:00:00');
    const runs = count >= 5000 ? 10 : 15;

    results.push(await bench('dateIndex', count, runs, () => buildReservationDateIndex(data)));
    results.push(await bench('searchSubstr', count, runs, () => fuzzySearchReservations(data, 'gonzalez 42')));
    results.push(await bench('searchTypoFuse', count, runs, () => fuzzySearchReservations(data, 'auditoro')));
    results.push(await bench('summarizeConflicts(compound)', count, Math.min(runs, 10), () => summarizeConflicts(data)));
    results.push(await bench('dailySummary(14spaces)', count, runs, () => computeAllRoomsDaySummary(enabledSpaces, '2026-10-05', dayBucket, [], { minSlotMinutes: 30 })));
    results.push(await bench('periodCount(month+day)', count, runs, () => {
      getAgendaPeriodCountFromIndex(index, data.length, 'calendar', targetDate);
      getAgendaPeriodCountFromIndex(index, data.length, 'daily', targetDate);
    }));
    results.push(await bench('hash', count, runs, () => calculateReservationsHash(data)));
    results.push(await bench('applicants', count, Math.min(runs, 10), () => buildApplicantSummaries(data, [])));
    results.push(await bench('zodAll', count, 5, () => data.map((r) => validateReservationWithZod(r))));
    results.push(await bench('pdfDay', count, 5, () => generateDailySchedulePdf({ dateStr: '2026-10-05', reservations: data, spaces: SPACES })));
  }

  // Repeated searches & extended-session heap stability check at 10,000 records
  const large = buildDataset(10000);
  const heapBeforeMb = Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2));
  const searchQueries = ['gonzalez', 'auditoro', 'taller 12', 'especial', 'gimnasio 10', 'sala 3', 'prestamo'];
  const searchBurstStart = performance.now();
  for (let i = 0; i < 200; i++) {
    fuzzySearchReservations(large, searchQueries[i % searchQueries.length]);
    summarizeConflicts(large);
  }
  const burstTotalMs = Number((performance.now() - searchBurstStart).toFixed(2));
  const heapAfterMb = Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2));

  // Concurrent /api/data/listen & /api/data/listen-batch stress with mock snapshot
  const mockDocs = large.slice(0, 2000).map((r) => ({ id: r.id, data: () => r }));
  const mockDb: any = {
    collection: () => ({
      orderBy: () => ({
        onSnapshot: (onNext: any) => {
          setTimeout(() => onNext({ docs: mockDocs, docChanges: () => [] }), 15);
          return () => {};
        },
        get: async () => ({ docs: mockDocs }),
      }),
      onSnapshot: (onNext: any) => {
        setTimeout(() => onNext({ docs: mockDocs, docChanges: () => [] }), 15);
        return () => {};
      },
      get: async () => ({ docs: mockDocs }),
    }),
  };

  const app = express();
  app.use(express.json());
  const mockSessions: any = {
    requireAuth: (req: any, _res: any, next: any) => {
      req.user = { username: 'admin', role: 'administrador', name: 'Admin' };
      next();
    },
  };
  registerDataApi(app, mockDb, mockSessions);

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const body = JSON.stringify({ path: 'reservas', kind: 'query', light: true, delta: true, version: '' });
  const concStart = performance.now();
  const responses = await Promise.all(
    Array.from({ length: 25 }, () =>
      fetch(`${baseUrl}/api/data/listen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip' },
        body,
      }).then((r) => r.text())
    )
  );
  const firstPayloadVersion = JSON.parse(responses[0].trim()).version;
  const revalidationStart = performance.now();
  const revalidated = await Promise.all(
    Array.from({ length: 25 }, () =>
      fetch(`${baseUrl}/api/data/listen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip' },
        body: JSON.stringify({ path: 'reservas', kind: 'query', light: true, delta: true, version: firstPayloadVersion }),
      }).then((r) => r.json())
    )
  );
  const concurrencyReport = {
    concurrentUsers: 25,
    initialBroadcastMs: Number((performance.now() - concStart).toFixed(2)),
    unchangedRevalidationMs: Number((performance.now() - revalidationStart).toFixed(2)),
    allUnchanged: revalidated.every((r) => r.unchanged === true),
  };

  server.close();

  const report = {
    generatedAt: new Date().toISOString(),
    runtime: process.version,
    scales: results,
    longSessionBurst: {
      iterations: 200,
      totalMs: burstTotalMs,
      heapBeforeMb,
      heapAfterMb,
      heapDeltaMb: Number((heapAfterMb - heapBeforeMb).toFixed(2)),
    },
    concurrencyReport,
  };

  writeFileSync('outputs/after-stress-benchmark.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ longSessionBurst: report.longSessionBurst, concurrencyReport }, null, 2));
  console.table(results);
}

void runStress();
