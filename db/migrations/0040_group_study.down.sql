DROP TABLE shelf.club_rsvps, shelf.club_sessions, shelf.room_sprints;
DROP VIEW shelf.completed_study;
UPDATE shelf.study_sessions
SET status = 'completed',
    accumulated_seconds = greatest(0, floor(extract(epoch FROM least(now(), sprint_ends_at) - last_resumed_at)))::bigint,
    updated_at = least(now(), sprint_ends_at), last_resumed_at = NULL
WHERE status = 'running' AND sprint_id IS NOT NULL;
ALTER TABLE shelf.study_sessions DROP COLUMN sprint_id, DROP COLUMN sprint_ends_at;
