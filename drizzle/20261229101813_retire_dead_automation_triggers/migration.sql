-- Automations on a trigger that never fired keep their steps, but start switched off on "upload":
-- left enabled, they would begin acting on files their owner never saw them touch.
UPDATE "flow"
SET
  "trigger_type" = 'upload',
  "enabled" = false,
  "graph" = CASE
    WHEN jsonb_typeof("graph" -> 'nodes') = 'array' AND jsonb_array_length("graph" -> 'nodes') > 0 THEN jsonb_set(
      "graph",
      '{nodes}',
      (
        SELECT jsonb_agg(
          CASE WHEN "node" ->> 'type' = 'trigger' THEN jsonb_set("node", '{config,triggerType}', '"upload"') ELSE "node" END
          ORDER BY "place"
        )
        FROM jsonb_array_elements("graph" -> 'nodes') WITH ORDINALITY AS "nodes" ("node", "place")
      )
    )
    ELSE "graph"
  END,
  "updated_at" = now()
WHERE "trigger_type" IN ('view', 'form-submit', 'schedule', 'manual');
