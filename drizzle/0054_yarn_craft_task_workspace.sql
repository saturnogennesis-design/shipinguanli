-- Enable the existing cross-border workflow for the explicitly selected project.
INSERT INTO cross_task_workspaces (project_id, enabled)
SELECT id, 1
FROM short_video_accounts
WHERE project_type = 'cross_border'
  AND name = '毛线工艺品'
  AND (
    SELECT count(*) FROM short_video_accounts
    WHERE project_type = 'cross_border' AND name = '毛线工艺品'
  ) = 1
ON CONFLICT (project_id) DO UPDATE
SET enabled = 1, updated_at = CURRENT_TIMESTAMP
WHERE cross_task_workspaces.enabled <> 1;
