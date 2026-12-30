import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return ['127.0.0.1:3000', '127.0.0.1:8087', '127.0.0.1:9099'].includes(url.host)
      ? route.continue()
      : route.abort();
  });
});

test('shows the sign-in screen and protects reservation data', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  const health = await request.get('/api/health');
  expect(health.ok()).toBe(true);
  expect((await health.json()).serverAuthEnabled).toBe(true);

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Acceso de emergencia' })).toBeVisible();
  const response = await page.request.post('/api/data/read', {
    data: { path: 'reservas', kind: 'query' },
  });
  expect(response.status()).toBe(401);
  expect(await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test('signs in with the emulator account and keeps the session read only', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Cuenta de prueba', exact: true }).click();
  await page.getByLabel('Contraseña de Cuenta de prueba').fill('Pruebas-locales-123!');
  const signedIn = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/auth/session' && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  expect((await signedIn).ok()).toBe(true);
  await expect(page.getByRole('button', { name: 'Acceso de emergencia' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nueva reserva' })).toHaveCount(0);
});
