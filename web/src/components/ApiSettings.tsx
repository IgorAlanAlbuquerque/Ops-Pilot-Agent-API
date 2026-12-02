import { useEffect, useRef, useState } from 'react';
import { normalizeApiBase, saveApiBase } from '../services/api-config';

export function ApiSettings({
  baseUrl,
  onClose,
  onSave,
}: {
  baseUrl: string;
  onClose: () => void;
  onSave: (baseUrl: string) => void;
}) {
  const [value, setValue] = useState(baseUrl);
  const [error, setError] = useState('');
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => closeRef.current?.focus(), []);

  async function pasteApiUrl() {
    setError('');
    if (typeof navigator.clipboard?.readText !== 'function') {
      setError('A leitura da área de transferência não está disponível. Cole a URL manualmente.');
      return;
    }

    let clipboardText: string;
    try {
      clipboardText = await navigator.clipboard.readText();
    } catch {
      setError('Não foi possível ler a área de transferência. Verifique a permissão ou cole a URL manualmente.');
      return;
    }

    try {
      setValue(normalizeApiBase(clipboardText));
    } catch {
      setError('A área de transferência não contém uma URL HTTP ou HTTPS válida.');
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      const origin = new URL(value).origin;
      const normalized = normalizeApiBase(origin);
      const saved = saveApiBase(normalized);
      onSave(saved);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'URL inválida.');
    }

  }

  let effectiveBase = '';
  try {
    effectiveBase = normalizeApiBase(value);
  } catch {
    effectiveBase = 'URL inválida';
  }

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="panel-header">
          <h2 id="settings-title">Configuração da API</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Fechar configurações">
            Fechar
          </button>
        </header>
        <form onSubmit={submit}>
          <label htmlFor="api-url">URL da API</label>
          <input
            id="api-url"
            type="url"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setError('');
            }}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby={error ? 'api-url-error' : 'api-url-help'}
          />
          <button type="button" onClick={() => void pasteApiUrl()}>
            Colar URL copiada
          </button>
          <p id="api-url-help">Exemplo: http://localhost:3000</p>
          {error ? <p id="api-url-error" className="error-text" role="alert">{error}</p> : null}
          <p className="effective-base">Base efetiva: {effectiveBase}</p>
          <button type="submit">Salvar</button>
        </form>
      </section>
    </div>
  );
}
