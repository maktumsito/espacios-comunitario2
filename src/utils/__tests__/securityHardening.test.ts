import { describe, expect, it } from 'vitest';
import {
  dataUrlToSafeBlob,
  escapeHtml,
  isSafeAttachmentDataUrl,
  isSafeMailtoEmail,
  isSafeSameOriginPath,
  sanitizeAttachmentFilename,
  verifyAttachmentMagicBytes,
} from '../attachmentSecurity';
import { buildCsvContent, escapeCsvCell } from '../csvExportImport';
import { redactRequestPersonalData } from '../requestAiPrivacy';
import { ReservationSchema } from '../../schemas/reservationSchema';
import { buildRfc2822Email, generateActivitiesEmailContent } from '../../services/gmailDispatchService';

describe('Frontend & Shared Security Hardening', () => {
  it('escapes HTML metacharacters in email preview and HTML generation (SEC-001)', () => {
    const xssPayload = '<img src=x onerror="alert(1)"><script>fetch("https://evil.test")</script>';
    expect(escapeHtml(xssPayload)).not.toContain('<script>');
    expect(escapeHtml(xssPayload)).not.toContain('<img');
    const { html } = generateActivitiesEmailContent({
      dates: ['2026-12-05'],
      customNote: xssPayload,
      activities: [
        {
          id: 'r1',
          fecha: '2026-12-05',
          horaInicio: '10:00',
          horaFin: '12:00',
          espacio: 'AUDITORIO',
          tipoActividad: 'Reunión',
          responsable: '<b>Evil</b>',
          descripcion: xssPayload,
          comentarios: '<svg onload=alert(1)>',
        },
      ],
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });

  it('strips CRLF header injection in buildRfc2822Email', () => {
    const raw = buildRfc2822Email({
      from: 'sender@example.invalid\r\nBcc: attacker@evil.invalid',
      to: ['dest@example.invalid'],
      subject: 'Prueba\r\nBcc: leak@evil.invalid',
      htmlBody: '<p>Hola</p>',
      textBody: 'Hola',
      attachments: [{ filename: 'planilla.pdf"\r\nX-Injected: 1', contentBase64: 'JVBERi0xLjQK' }],
    });
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    expect(decoded).not.toContain('\r\nBcc: attacker@evil.invalid');
    expect(decoded).not.toContain('\r\nX-Injected:');
  });

  it('rejects SVG/HTML/oversized Data URLs and enforces binary magic bytes (SEC-002)', () => {
    expect(isSafeAttachmentDataUrl('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+')).toBe(false);
    expect(isSafeAttachmentDataUrl('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==')).toBe(false);
    expect(isSafeAttachmentDataUrl('javascript:alert(1)')).toBe(false);

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
    const htmlFakePdf = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    expect(verifyAttachmentMagicBytes(pdfBytes, 'application/pdf')).toBe(true);
    expect(verifyAttachmentMagicBytes(htmlFakePdf, 'application/pdf')).toBe(false);

    const validPdfDataUrl = `data:application/pdf;base64,${Buffer.from(pdfBytes).toString('base64')}`;
    const spoofedPdfDataUrl = `data:application/pdf;base64,${Buffer.from(htmlFakePdf).toString('base64')}`;
    expect(dataUrlToSafeBlob(validPdfDataUrl)).not.toBeNull();
    expect(dataUrlToSafeBlob(spoofedPdfDataUrl)).toBeNull();
    expect(sanitizeAttachmentFilename('../../etc/passwd<script>.pdf')).toBe('._._etc_passwdscript.pdf');
  });

  it('strips unexpected mass-assignment properties and rejects unsafe attachments in ReservationSchema', () => {
    const valid = ReservationSchema.safeParse({
      id: 'res-1',
      fecha: '2026-12-05',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'AUDITORIO',
      responsable: 'Persona Ficticia',
      tipoActividad: 'Reunión',
      descripcion: 'Reunión comunitaria',
      isMasterAdmin: true,
      __protoPollutionAttempt: 'bad',
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect((valid.data as any).isMasterAdmin).toBeUndefined();
      expect((valid.data as any).__protoPollutionAttempt).toBeUndefined();
    }

    const badAttachment = ReservationSchema.safeParse({
      id: 'res-2',
      fecha: '2026-12-05',
      horaInicio: '10:00',
      horaFin: '12:00',
      espacio: 'AUDITORIO',
      responsable: 'Persona Ficticia',
      tipoActividad: 'Reunión',
      descripcion: 'Reunión comunitaria',
      cartaCompromisoAdjunta: {
        name: 'carta.svg',
        type: 'image/svg+xml',
        size: 100,
        dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        uploadedAt: '2026-12-05T10:00:00Z',
      },
    });
    expect(badAttachment.success).toBe(false);
  });

  it('neutralizes CSV formula injection and supports PII minimization mode', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('|calc')).toBe('"\'|calc"');
    expect(escapeCsvCell('+1234')).toBe('"\'+1234"');
    expect(escapeCsvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');

    const minimalCsv = buildCsvContent([
      {
        id: 'r1',
        fecha: '2026-12-05',
        horaInicio: '10:00',
        horaFin: '11:00',
        espacio: 'SALA 1',
        responsable: 'Usuario Ficticio',
        rut: '11.111.111-1',
        domicilio: 'Calle Ficticia 123',
        telefonoContacto: '+56911111111',
        emailContacto: 'ficticio@example.invalid',
        tipoActividad: 'Reunión',
        descripcion: 'Reunión',
        actividadRecurrente: 'No',
      },
    ], { includePersonalData: false });
    expect(minimalCsv).not.toContain('11.111.111-1');
    expect(minimalCsv).not.toContain('Calle Ficticia 123');
    expect(minimalCsv).not.toContain('ficticio@example.invalid');
  });

  it('redacts landlines, addresses and minor references in requestAiPrivacy', () => {
    const input = 'Cumpleaños de Sofía Pérez, 7 años, apoderado: Juan Pérez, fono +56 2 2345 6789, Calle Los Alamos N° 450 Depto 12, RUT 12345678';
    const redacted = redactRequestPersonalData(input);
    expect(redacted).not.toContain('Sofía Pérez');
    expect(redacted).not.toContain('7 años');
    expect(redacted).not.toContain('2345 6789');
    expect(redacted).not.toContain('Los Alamos');
    expect(redacted).not.toContain('12345678');
  });

  it('validates mailto emails and same-origin relative navigation paths', () => {
    expect(isSafeMailtoEmail('vecino@example.invalid')).toBe(true);
    expect(isSafeMailtoEmail('vecino@example.invalid?cc=leak@evil.invalid')).toBe(false);
    expect(isSafeMailtoEmail('vecino@example.invalid\r\nBcc:x@y.cl')).toBe(false);
    expect(isSafeSameOriginPath('/')).toBe(true);
    expect(isSafeSameOriginPath('/?view=calendar')).toBe(true);
    expect(isSafeSameOriginPath('//evil.example.invalid')).toBe(false);
    expect(isSafeSameOriginPath('https://evil.example.invalid')).toBe(false);
    expect(isSafeSameOriginPath('javascript:alert(1)')).toBe(false);
  });
});
