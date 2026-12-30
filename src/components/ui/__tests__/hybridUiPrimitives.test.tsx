// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { cn } from '../../../lib/utils';
import { AppMotionProvider, Button, Card, CardContent, CardHeader, CardTitle, MotionSurface } from '../index';

describe('Hybrid shadcn/ui + lightweight Motion primitives', () => {
  it('merges conditional Tailwind classes cleanly via cn()', () => {
    expect(cn('px-4 py-2', false && 'hidden', 'px-6')).toBe('py-2 px-6');
  });

  it('renders Button with accessible hit targets, variants, and click handler', () => {
    const onClick = vi.fn();
    render(
      <Button variant="outline" size="default" onClick={onClick}>
        Guardar
      </Button>
    );
    const btn = screen.getByRole('button', { name: 'Guardar' });
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.className).toContain('min-h-11');
    expect(btn.className).toContain('border-[var(--border-control)]');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders Card variants including calibrated print-safe Frosted Glass', () => {
    const { container } = render(
      <Card variant="glass" data-testid="glass-card">
        <CardHeader>
          <CardTitle>Acceso</CardTitle>
        </CardHeader>
        <CardContent>Contenido</CardContent>
      </Card>
    );
    const card = container.querySelector('[data-testid="glass-card"]') as HTMLElement;
    expect(card.className).toContain('rounded-[28px]');
    expect(card.className).toContain('backdrop-blur-md');
    expect(card.className).toContain('print:backdrop-blur-none');
    expect(screen.getByText('Acceso')).toBeTruthy();
  });

  it('renders MotionSurface inside strict LazyMotion domAnimation provider', () => {
    render(
      <AppMotionProvider>
        <MotionSurface data-testid="motion-panel">
          <span>Panel animado</span>
        </MotionSurface>
      </AppMotionProvider>
    );
    expect(screen.getByTestId('motion-panel')).toBeTruthy();
    expect(screen.getByText('Panel animado')).toBeTruthy();
  });
});
