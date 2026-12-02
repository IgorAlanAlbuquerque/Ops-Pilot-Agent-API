type Props = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
};

export function ChatComposer({ value, onChange, onSubmit, disabled }: Props) {
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor="chat-message">Mensagem para o OpsPilot</label>
      <div className="composer-row">
        <textarea
          id="chat-message"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={2}
          placeholder="Pergunte sobre alertas ou incidentes..."
        />
        <button type="submit" disabled={disabled || value.trim().length === 0}>
          Enviar
        </button>
      </div>
    </form>
  );
}
