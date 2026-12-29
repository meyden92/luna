import { z } from 'zod';

export const QUESTION_MAX_LENGTH = 300;

/** Trigger kinds, in the order the "When" select offers them. Each one is dispatched somewhere. */
export const TRIGGER_TYPES = ['upload', 'analysed'] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

const flowPositionSchema = z.object({ x: z.number(), y: z.number() });

const triggerNodeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('trigger'),
  position: flowPositionSchema,
  config: z.object({
    triggerType: z.enum(TRIGGER_TYPES),
  }),
});

export const tagNodeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('tag'),
  position: flowPositionSchema,
  config: z.object({ tags: z.array(z.string().min(1)).max(20) }),
});

export const privacyNodeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('privacy'),
  position: flowPositionSchema,
  config: z.object({ private: z.boolean() }),
});

export const routeNodeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('route-folder'),
  position: flowPositionSchema,
  config: z.object({ folderId: z.string().min(1) }),
});

export const conditionNodeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('condition'),
  position: flowPositionSchema,
  config: z.object({
    field: z.enum(['title', 'contentType', 'tags']),
    contains: z.string().min(1),
  }),
});

/** A yes-or-no Question the Assistant answers per image, in the User's own words. */
export const questionNodeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('question'),
  position: flowPositionSchema,
  config: z.object({ question: z.string().min(1).max(QUESTION_MAX_LENGTH) }),
});

export const flowNodeSchema = z.discriminatedUnion('type', [
  triggerNodeSchema,
  tagNodeSchema,
  privacyNodeSchema,
  routeNodeSchema,
  conditionNodeSchema,
  questionNodeSchema,
]);

// What the automations screen holds while the owner is still typing: the same
// nodes, but a filter text, folder or Question that is still blank is allowed. It is never
// stored; `flowGraphSchema` guards the save.
const conditionDraftNodeSchema = conditionNodeSchema.extend({
  config: conditionNodeSchema.shape.config.extend({ contains: z.string() }),
});
const routeDraftNodeSchema = routeNodeSchema.extend({ config: z.object({ folderId: z.string() }) });
const questionDraftNodeSchema = questionNodeSchema.extend({ config: z.object({ question: z.string().max(QUESTION_MAX_LENGTH) }) });

const flowDraftNodeSchema = z.discriminatedUnion('type', [
  triggerNodeSchema,
  tagNodeSchema,
  privacyNodeSchema,
  routeDraftNodeSchema,
  conditionDraftNodeSchema,
  questionDraftNodeSchema,
]);

export const flowEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  handle: z.string().optional(),
});

export const flowGraphSchema = z
  .object({
    nodes: z.array(flowNodeSchema).min(1).max(50),
    edges: z.array(flowEdgeSchema).max(100),
  })
  .superRefine((graph, ctx) => {
    const ids = new Set(graph.nodes.map((node) => node.id));
    if (!graph.nodes.some((node) => node.type === 'trigger')) {
      ctx.addIssue({ code: 'custom', message: 'A flow requires a trigger node.', path: ['nodes'] });
    }
    for (const edge of graph.edges) {
      if (!ids.has(edge.from) || !ids.has(edge.to)) {
        ctx.addIssue({ code: 'custom', message: 'Edges must connect existing nodes.', path: ['edges'] });
      }
    }
  });

/** `flowGraphSchema` for a graph still being edited: blank filter text, folder choices and Questions pass. */
export const flowDraftGraphSchema = z.object({
  nodes: z.array(flowDraftNodeSchema).min(1).max(50),
  edges: z.array(flowEdgeSchema).max(100),
});

export const createFlowSchema = z.object({
  name: z.string().min(1).max(120),
  triggerType: z.enum(TRIGGER_TYPES),
  graph: flowGraphSchema,
  enabled: z.boolean().default(true),
});

export const SENTENCE_MAX_LENGTH = 500;

export const createFlowFromSentenceSchema = z.object({ sentence: z.string().trim().min(1).max(SENTENCE_MAX_LENGTH) });

export const updateFlowSchema = createFlowSchema.extend({
  id: z.string().min(1),
});

export type FlowGraph = z.infer<typeof flowGraphSchema>;
export type FlowNode = z.infer<typeof flowNodeSchema>;
