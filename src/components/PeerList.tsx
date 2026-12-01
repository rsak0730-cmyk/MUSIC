import type { Peer } from '@shared/protocol';
import { Icon } from './Icon';

interface PeerListProps {
  peers: Peer[];
  hostId: string;
  youId: string | null;
  onCopyInvite: () => void;
}

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

export function PeerList({ peers, hostId, youId, onCopyInvite }: PeerListProps): React.JSX.Element {
  return (
    <section className="glass peers" data-tier="panel" aria-labelledby="peers-title">
      <div className="panel-head" style={{ marginBottom: 'var(--s-3)' }}>
        <h2 id="peers-title">
          <Icon name="people" size={16} />
          In the room
          <span className="chip chip--neutral">{peers.length}</span>
        </h2>
        <button type="button" className="icon-btn" style={{ width: 32, height: 32 }} aria-label="Copy invite link" onClick={onCopyInvite}>
          <Icon name="link" size={16} />
        </button>
      </div>

      <ul className="peers__list" role="list">
        {peers.map((peer) => (
          <li key={peer.id} className="peer" data-you={peer.id === youId || undefined}>
            <span className="peer__avatar" aria-hidden="true">
              {initials(peer.name)}
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="peer__name">{peer.name}</div>
              <div className="peer__meta">
                {peer.id === hostId ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Icon name="crown" size={11} /> Host
                  </span>
                ) : (
                  'Listener'
                )}
              </div>
            </div>
            <span className="peer__meta">{peer.rttMs >= 0 ? `${peer.rttMs} ms` : ''}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
