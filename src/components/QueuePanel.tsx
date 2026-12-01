import type { MediaItem } from '@shared/protocol';
import { Icon } from './Icon';

interface QueuePanelProps {
  queue: MediaItem[];
  currentId: string | null;
  isHost: boolean;
  onPlayNow: (id: string) => void;
  onRemove: (id: string) => void;
  onSearch: () => void;
}

export function QueuePanel({ queue, currentId, isHost, onPlayNow, onRemove, onSearch }: QueuePanelProps): React.JSX.Element {
  return (
    <section className="glass queue" data-tier="panel" aria-labelledby="queue-title">
      <div className="panel-head">
        <h2 id="queue-title">
          <Icon name="queue" size={16} />
          Up next
          <span className="chip chip--neutral">{queue.length}</span>
        </h2>
        <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} aria-label="Add a track" onClick={onSearch}>
          <Icon name="plus" size={18} />
        </button>
      </div>

      {queue.length === 0 ? (
        <div className="empty">
          <span className="empty__icon">
            <Icon name="queue" size={22} />
          </span>
          <p>The queue is empty. Anything you add plays for everyone.</p>
        </div>
      ) : (
        <ul className="queue__list" role="list">
          {queue.map((item, index) => (
            <li key={item.id} className="queue__item" data-current={item.id === currentId || undefined}>
              <img className="queue__thumb" src={item.thumbnail} alt="" loading="lazy" width={44} height={44} />
              <div className="queue__meta">
                <span className="queue__title" title={item.title}>
                  {item.title}
                </span>
                <span className="queue__sub">
                  {item.artist}
                  {item.addedByName ? ` · added by ${item.addedByName}` : ''}
                </span>
              </div>
              <div className="queue__actions">
                {index === 0 && isHost ? (
                  <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label={`Play ${item.title} now`} onClick={() => onPlayNow(item.id)}>
                    <Icon name="play" size={16} />
                  </button>
                ) : null}
                <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label={`Remove ${item.title} from the queue`} onClick={() => onRemove(item.id)}>
                  <Icon name="x" size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
