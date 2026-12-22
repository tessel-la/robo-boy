import { useState } from 'react';
import type { ControlStatus, ControlWork } from './ControlSession';

const KIND: Record<ControlWork['kind'], string> = {
  service: 'Service',
  action: 'Action',
  tree: 'Persistent tree',
  check: 'Topic commands',
  unknown: 'Unknown work',
};

const duration = (seconds: number) =>
  seconds < 60
    ? `${seconds} s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} min`
      : `${Math.floor(seconds / 3600)} h`;

const detail = (work: ControlWork) =>
  work.kind === 'unknown'
    ? 'The ROS stack has no record of what it was'
    : [
        work.name && KIND[work.kind],
        work.session && `from ${work.session}`,
        duration(work.seconds),
        work.waitingOn?.length && `waiting on ${work.waitingOn.join(', ')}`,
        work.late && 'no reply yet',
        work.checking && 'asking the robot whether it ended',
      ]
        .filter(Boolean)
        .join(' · ');

/** What keeps the robot reserved, and the way out when ROS can never confirm it ended. */
export function UnfinishedWork({ status, onClear }: { status: ControlStatus; onClear: (clearId: string) => void }) {
  // Holds what was reviewed, so a changed list asks again instead of clearing something unseen.
  const [reviewing, setReviewing] = useState<string | null>(null);
  const { work = [], clearId } = status;
  if (!work.length) return null;
  return (
    <section className="robot-control-section" aria-label="Unfinished work">
      <strong>Unfinished work</strong>
      <ul className="robot-control-work">
        {work.map((item, index) => (
          <li key={index}>
            <span>{item.name || KIND[item.kind]}</span>
            <small>{detail(item)}</small>
          </li>
        ))}
      </ul>
      {clearId &&
        (reviewing === clearId ? (
          <div className="robot-control-request" role="group" aria-label="Confirm clearing unfinished work">
            <p>
              Check that the robot has stopped. Clearing doesn&apos;t stop it: it only lets someone take control again.
            </p>
            <div className="robot-control-request-actions">
              <button
                className="robot-control-action is-release"
                type="button"
                onClick={() => {
                  setReviewing(null);
                  onClear(clearId);
                }}
              >
                Robot has stopped, clear
              </button>
              <button className="robot-control-action" type="button" onClick={() => setReviewing(null)}>
                Keep waiting
              </button>
            </div>
          </div>
        ) : (
          <button className="robot-control-action" type="button" onClick={() => setReviewing(clearId)}>
            Clear unfinished work
          </button>
        ))}
    </section>
  );
}
