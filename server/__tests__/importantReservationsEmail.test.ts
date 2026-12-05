import express from 'express';
import type { Reservation } from '../../src/types';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createImportantEmailService, registerImportantEmailRoutes, type ImportantEmailDependencies } from '../importantReservationsEmail';
import { checkIndependentDispatches } from '../scheduledDispatch';
import { defaultImportantEmailConfig, type ImportantEmailState } from '../../src/utils/importantReservationsEmail';

function setup() {
  let saved = { ...defaultImportantEmailConfig(), enabled: true, recipients: ['ana@example.cl'] };
  let state: ImportantEmailState = {};
  const deps = {
    readConfig: vi.fn(async () => saved), writeConfig: vi.fn(async value => { saved = value; }),
    readState: vi.fn(async () => state), writeState: vi.fn(async value => { state = value; }),
    reservations: vi.fn<ImportantEmailDependencies['reservations']>(async () => [{ id: 'event', fecha: '2026-12-05', horaInicio: '09:00', horaFin: '10:00', espacio: 'Sala', responsable: 'Ana', tipoActividad: 'Taller', descripcion: 'Actividad', importante: 'Sí', actividadRecurrente: 'No' } as Reservation]),
    send: vi.fn<ImportantEmailDependencies['send']>(async () => ({ success: true })),
    now: () => new Date('2026-12-04T11:30:00Z')
  };
  return { deps, service: createImportantEmailService(deps), config: saved };
}

describe('important reservations scheduler', () => {
  it('sends eligible events without attachments and deduplicates concurrent and daily checks', async () => {
    const { deps, service } = setup();
    const first = service.check(), second = service.check();
    expect(first).toBe(second);
    expect((await first).success).toBe(true);
    expect((await service.check()).skipped).toBe(true);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send.mock.calls[0][0]).toEqual(expect.objectContaining({ purpose: 'automated_important_reservations', bodyText: expect.stringContaining('Actividad') }));
    expect(deps.send.mock.calls[0][0]).not.toHaveProperty('attachments');
    expect(deps.reservations).toHaveBeenCalledWith({ from: '2026-12-05', to: '2026-12-09' });
    expect(deps.writeState).toHaveBeenCalledWith({ lastDispatchDate: '2026-12-04', lastSentAt: '2026-12-04T11:30:00.000Z' });
  });
  it('skips empty reminders without claiming delivery or marking the day sent', async () => {
    const { deps, service } = setup();
    deps.reservations.mockResolvedValueOnce([]);
    expect((await service.check()).skipped).toBe(true);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.writeState).not.toHaveBeenCalled();
    expect((await service.check()).success).toBe(true);
  });
  it('sends Thursday and Friday for a Sunday event and skips the weekend', async () => {
    const { deps, service, config } = setup();
    const [event] = await deps.reservations({ from: '2026-12-04', to: '2026-12-06' });
    deps.reservations.mockClear();
    deps.reservations.mockResolvedValue([{ ...event, fecha: '2026-12-06' }]);
    await service.save({ ...config, leadDays: 2 });
    let current = new Date('2026-12-02T11:30:00Z');
    deps.now = () => current;
    expect((await service.check()).skipped).toBe(true);
    for (const day of ['03', '04']) {
      current = new Date(`2026-12-${day}T11:30:00Z`);
      expect((await service.check()).success).toBe(true);
      expect((await service.check()).skipped).toBe(true);
    }
    for (const day of ['05', '06', '07']) {
      current = new Date(`2026-12-${day}T11:30:00Z`);
      expect((await service.check()).skipped).toBe(true);
    }
    expect(deps.send).toHaveBeenCalledTimes(2);
    expect(deps.writeState).toHaveBeenCalledTimes(2);
  });
  it('migrates fixed saved settings and reports the new default explicitly', async () => {
    const { deps, service, config } = setup();
    const { leadDays, ...common } = config;
    deps.readConfig.mockResolvedValueOnce({ ...common, daysOfWeek: [5], range: { mode: 'fixed', from: '2020-01-01', to: '2020-02-01' } } as any);
    const loaded = await service.load();
    expect(loaded.config).toEqual(config);
    expect(loaded.migrationNotice).toContain('viernes');
    expect(deps.writeConfig).not.toHaveBeenCalled();
  });
  it('retries failed delivery and never marks failures as sent', async () => {
    const { deps, service } = setup();
    deps.send.mockResolvedValueOnce({ success: false });
    expect((await service.check()).success).toBe(false);
    expect(deps.writeState).not.toHaveBeenCalled();
    expect((await service.check()).success).toBe(true);
    expect(deps.send).toHaveBeenCalledTimes(2);
  });
  it('does not send a false empty notice when reading reservations fails', async () => {
    const { deps, service } = setup();
    deps.reservations.mockRejectedValueOnce(new Error('Firestore unavailable'));
    expect((await service.check()).success).toBe(false);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.writeState).not.toHaveBeenCalled();
    expect((await service.check()).success).toBe(true);
  });
  it('does not resend in the same process when persisting an already delivered message fails', async () => {
    const { deps, service } = setup();
    deps.writeState.mockRejectedValueOnce(new Error('Firestore unavailable'));
    expect((await service.check()).success).toBe(false);
    expect((await service.check()).skipped).toBe(true);
    expect(deps.send).toHaveBeenCalledOnce();
  });
  it('honors the shared delivery claim without writing a false success', async () => {
    const { deps, service } = setup();
    deps.send.mockResolvedValueOnce({ success: false, skipped: true });
    expect((await service.check()).skipped).toBe(true);
    expect(deps.writeState).not.toHaveBeenCalled();
  });
  it('saves preferences separately from delivery state and preview never sends', async () => {
    const { deps, service, config } = setup();
    await service.check();
    await service.save({ ...config, fields: ['comentarios'] });
    expect(deps.writeState).toHaveBeenCalledTimes(1);
    expect((await service.load()).state.lastDispatchDate).toBe('2026-12-04');
    expect((await service.preview(config)).total).toBe(1);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect((await service.check()).skipped).toBe(true);
  });
  it('does not query reservations when disabled or before scheduled time', async () => {
    const { deps, service, config } = setup();
    await service.save({ ...config, enabled: false });
    expect((await service.check()).skipped).toBe(true);
    await service.save({ ...config, sendTime: '09:00' });
    expect((await service.check()).skipped).toBe(true);
    expect(deps.reservations).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
  it('continues independent jobs after a failure and permits retry without resending the successful job', async () => {
    const { deps, service } = setup();
    const legacy = vi.fn().mockRejectedValueOnce(new Error('legacy failed')).mockResolvedValueOnce({ success: false, skipped: true, message: 'skip' });
    expect((await checkIndependentDispatches([legacy, service.check])).success).toBe(false);
    expect(deps.send).toHaveBeenCalledOnce();
    expect((await checkIndependentDispatches([legacy, service.check])).skipped).toBe(true);
    expect(deps.send).toHaveBeenCalledOnce();
    const other = vi.fn(async () => ({ success: true, message: 'sent' }));
    expect((await checkIndependentDispatches([async () => { throw Error(); }, other])).success).toBe(false);
    expect(other).toHaveBeenCalledOnce();
  });
});

describe('important email routes', () => {
  it('requires admin/coordinator, validates and previews without sending', async () => {
    const { deps, service, config } = setup();
    const app = express(); app.use(express.json());
    registerImportantEmailRoutes(app, (req, res, next) => {
      if (!req.get('X-Test-Role')) { res.sendStatus(401); return; }
      (req as any).user = { role: req.get('X-Test-Role') }; next();
    }, service);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/email/important-reservations`;
    try {
      expect((await fetch(`${base}/config`)).status).toBe(401);
      expect((await fetch(`${base}/config`, { headers: { 'X-Test-Role': 'Operador' } })).status).toBe(403);
      const headers = { 'X-Test-Role': 'Coordinador', 'Content-Type': 'application/json' };
      const loaded = await fetch(`${base}/config`, { headers });
      expect(loaded.headers.get('cache-control')).toBe('no-store');
      expect((await loaded.json()).config).toEqual(config);
      expect((await fetch(`${base}/config`, { method: 'POST', headers, body: JSON.stringify({ ...config, fields: [] }) })).status).toBe(400);
      expect(deps.writeConfig).not.toHaveBeenCalled();
      expect((await fetch(`${base}/config`, { method: 'POST', headers, body: JSON.stringify(config) })).status).toBe(200);
      const preview = await fetch(`${base}/preview`, { method: 'POST', headers, body: JSON.stringify(config) });
      expect((await preview.json()).total).toBe(1);
      expect(deps.send).not.toHaveBeenCalled();
      expect(deps.writeState).not.toHaveBeenCalled();
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
