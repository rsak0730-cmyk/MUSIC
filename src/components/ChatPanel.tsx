import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatMessage } from '@shared/protocol';
import { REACTION_ICONS, Icon } from './Icon';

interface ChatPanelProps {
  messages: ChatMessage[];
  onSend: (text: string) => void;
  onReact: (emoji: string) => void;
  youId: string | null;
}

export function ChatPanel({ messages, onSend, onReact, youId }: ChatPanelProps): React.JSX.Element {
  const [text, setText] = useState('');
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    onSend(value);
    setText('');
  };

  return (
    <section className="glass chat" data-tier="panel" aria-labelledby="chat-title">
      <div className="panel-head">
        <h2 id="chat-title">
          <Icon name="chat" size={16} />
          Room chat
        </h2>
        <div className="reactions" role="group" aria-label="Send a reaction">
          {REACTION_ICONS.map((r) => (
            <button
              key={r.emoji}
              type="button"
              className="reaction-btn"
              aria-label={r.label}
              title={r.label}
              onClick={() => onReact(r.emoji)}
            >
              {r.emoji}
            </button>
          ))}
        </div>
      </div>

      <div className="chat__log" ref={logRef} role="log" aria-live="polite" aria-relevant="additions">
        {messages.length === 0 ? (
          <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
            No messages yet — say hello.
          </p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="chat__msg" data-system={m.system || undefined}>
              {m.system ? (
                <span className="chat__text">{m.text}</span>
              ) : (
                <>
                  <span className="chat__author" style={m.authorId === youId ? { color: 'var(--accent-strong)' } : undefined}>
                    {m.authorName}
                  </span>
                  <span className="chat__text">{m.text}</span>
                </>
              )}
            </div>
          ))
        )}
      </div>

      <form className="chat__form" onSubmit={submit}>
        <input
          className="chat__input"
          placeholder="Message the room…"
          value={text}
          maxLength={240}
          aria-label="Message"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="icon-btn" aria-label="Send message" disabled={!text.trim()}>
          <Icon name="sparkle" size={18} />
        </button>
      </form>
    </section>
  );
}
