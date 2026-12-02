import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiSettings } from './ApiSettings';
import { DEFAULT_API_BASE } from '../services/api-config';

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function setClipboardRead(readText: () => Promise<string>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText },
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

describe('ApiSettings clipboard paste', () => {
  it('normalizes a copied tunnel URL and saves it only on submit', async () => {
    setClipboardRead(async () => 'https://sample.trycloudflare.com/');
    const onSave = vi.fn();
    render(<ApiSettings baseUrl={DEFAULT_API_BASE} onClose={vi.fn()} onSave={onSave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Colar URL copiada' }));

    const input = screen.getByRole('textbox', { name: 'URL da API' });
    await waitFor(() => expect(input).toHaveValue('https://sample.trycloudflare.com/opspilot/'));
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(onSave).toHaveBeenCalledWith('https://sample.trycloudflare.com/opspilot/');
  });

  it.each(['', 'not a URL'])('reports invalid clipboard contents (%j) and keeps manual editing available', async (text) => {
    setClipboardRead(async () => text);
    render(<ApiSettings baseUrl={DEFAULT_API_BASE} onClose={vi.fn()} onSave={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Colar URL copiada' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'URL da API' });
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: 'https://manual.example' } });
    expect(input).toHaveValue('https://manual.example');
  });

  it('reports denied clipboard access and keeps manual editing available', async () => {
    setClipboardRead(async () => {
      throw new DOMException('Permission denied', 'NotAllowedError');
    });
    render(<ApiSettings baseUrl={DEFAULT_API_BASE} onClose={vi.fn()} onSave={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Colar URL copiada' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'URL da API' })).toBeEnabled();
  });

  it('reports when clipboard reading is unavailable', async () => {
    Reflect.deleteProperty(navigator, 'clipboard');
    render(<ApiSettings baseUrl={DEFAULT_API_BASE} onClose={vi.fn()} onSave={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Colar URL copiada' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'URL da API' })).toBeEnabled();
  });
});
