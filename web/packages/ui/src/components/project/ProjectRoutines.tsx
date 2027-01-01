import { Row, RowList } from '@nodaic/ui';
import { Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { describeError, type Routine } from '../../api';
import { useApi } from '../../ApiContext';
import { describeSchedule, untilText } from '../../lib/routines';
import { Note, Skeleton, useMinuteTick } from '../common';
import { Button } from '../ui/button';
import { ColumnPart } from './ProjectFrame';

/** The routines of a project, a row each; a press opens their page. */
export function ProjectRoutines({ projectId, onOpen }: Readonly<{ projectId: string; onOpen: () => void }>) {
  const api = useApi();
  useMinuteTick();
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    api.allRoutines().then(
      (list) => current && setRoutines(list.routines.filter((r) => r.project_id === projectId)),
      (e: unknown) => current && setError(describeError(e)),
    );
    return () => {
      current = false;
    };
  }, [api, projectId]);
  return (
    <ColumnPart title="Routines" count={routines?.length}>
      {!routines && !error && <Skeleton label="Loading the routines…" rows={2} tile className="-mx-2.5" />}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {!!routines?.length && (
        <RowList label="Routines" className="-mx-2.5 -mt-1">
          {routines.map((r) => (
            <Row
              key={r.id}
              size="small"
              mark={<Clock aria-hidden="true" />}
              detail={describeSchedule(r.schedule)}
              end={r.enabled ? r.next_run && untilText(r.next_run) : 'paused'}
              look={r.enabled ? 'plain' : 'quiet'}
              onClick={onOpen}
            >
              {r.name}{' '}
            </Row>
          ))}
        </RowList>
      )}
      {(error || routines?.length === 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {routines && <Note>None yet.</Note>}
          <Button size="sm" tone="info" onClick={onOpen}>
            Open Routines
          </Button>
        </div>
      )}
    </ColumnPart>
  );
}
