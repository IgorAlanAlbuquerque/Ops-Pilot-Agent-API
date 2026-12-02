import { useEffect, useState } from 'react';
import './styles.css';
import { ApiSettings } from './components/ApiSettings';
import { ChatComposer } from './components/ChatComposer';
import { PendingDecisionCard } from './components/PendingDecisionCard';
import { TraceViewer } from './components/TraceViewer';
import { submitMessage } from './services/chat-controller';
import { initialConversation } from './services/chat-state';
import { loadApiBase } from './services/api-config';
import { loadTheme, saveTheme, type Theme } from './services/theme';
import type { TraceEvent } from './types/trace';

function App() {
  const [conversation, setConversation] = useState(initialConversation);
  const [draft, setDraft] = useState('');
  const [baseUrl, setBaseUrl] = useState(loadApiBase);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [trace, setTrace] = useState<TraceEvent[] | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  async function send() {
    if (draft.trim().length === 0 || conversation.status === 'sending') return;
    const next = await submitMessage(conversation, baseUrl, draft);
    setConversation(next);
    setDraft(next.status === 'error' ? draft : '');
  }

  function decide(messageId: string, decision: 'approved' | 'denied') {
    setConversation((current) => ({
      ...current,
      messages: current.messages.map((message) =>
        message.id === messageId && message.pendingDecision?.status === 'pending'
          ? { ...message, pendingDecision: { ...message.pendingDecision, status: decision } }
          : message,
      ),
    }));
  }

  return (
    <main className="war-room">
      <header className="topbar">
        <div>
          <p className="eyebrow">Operações</p>
          <h1>War Room</h1>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="icon-button"
            aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
            onClick={() => {
              const next = theme === 'dark' ? 'light' : 'dark';
              setTheme(next);
              saveTheme(next);
            }}
          >
            {theme === 'dark' ? '☀' : '◐'}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Configurações da API"
            onClick={() => setSettingsOpen(true)}
          >
            ⚙
          </button>
        </div>
      </header>

      <section className="chat-layout" aria-label="Chat do OpsPilot">
        <div className="chat-shell">
          <div className="messages" aria-live="polite">
            {conversation.messages.length === 0 ? (
              <div className="empty-state">
                <h2>Pronto para o plantão</h2>
                <p>Envie uma mensagem sobre alertas, incidentes ou runbooks.</p>
              </div>
            ) : (
              conversation.messages.map((message) => (
                <article
                  key={message.id}
                  className={`message ${message.role}`}
                  aria-label={message.role === 'user' ? 'Mensagem do operador' : 'Resposta do OpsPilot'}
                >
                  <p>{message.content}</p>
                  {message.trace && message.trace.length > 0 ? (
                    <button type="button" className="trace-button" onClick={() => setTrace(message.trace ?? [])}>
                      Ver raciocínio
                    </button>
                  ) : null}
                  {message.pendingDecision ? (
                    <PendingDecisionCard
                      status={message.pendingDecision.status}
                      prompt={message.pendingDecision.prompt}
                      onDecision={(decision) => decide(message.id, decision)}
                    />
                  ) : null}
                </article>
              ))
            )}
            {conversation.status === 'sending' ? (
              <p className="loading" role="status">OpsPilot está analisando...</p>
            ) : null}
            {conversation.error ? (
              <p className="error-banner" role="alert">
                {conversation.error}
              </p>
            ) : null}
          </div>
          <ChatComposer
            value={draft}
            onChange={setDraft}
            onSubmit={send}
            disabled={conversation.status === 'sending'}
          />
        </div>
      </section>

      {trace ? <TraceViewer events={trace} onClose={() => setTrace(null)} /> : null}
      {settingsOpen ? (
        <ApiSettings
          baseUrl={baseUrl}
          onClose={() => setSettingsOpen(false)}
          onSave={(value) => setBaseUrl(value)}
        />
      ) : null}
    </main>
  );
}

export default App;
