import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { jiraReadScopes, jiraWriteScopes } from "./scopes.ts";

const service = "jira";

interface JiraActionSource {
  name: JiraActionName;
  readonly operationType: ActionDefinition["operationType"];
  description: string;
  requiredScopes: string[];
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
}

const objectSchema = s.record(true, { description: "Jira API object." });
const adfDocument = s.object(
  {
    type: s.literal("doc", { description: "ADF root node type." }),
    version: s.integer({ description: "ADF document version." }),
    content: s.array(s.unknown("ADF top-level node."), { description: "ADF content nodes." }),
  },
  {
    required: ["type", "version", "content"],
    additionalProperties: true,
    description: "Atlassian Document Format document.",
  },
);
const expand = s.array(s.string({ minLength: 1, description: "Jira expand token." }), {
  minItems: 1,
  description: "Additional Jira expand tokens.",
});
const includeFields = s.array(s.string({ minLength: 1, description: "Jira field ID or name." }), {
  minItems: 1,
  description: "Additional Jira issue fields.",
});
const limit = s.integer({ minimum: 1, maximum: 100, description: "Maximum items to return in one Jira page." });
const opaqueCursor = s.string({ minLength: 1, description: "Opaque pagination cursor returned by Jira." });
const startAtCursor = s.stringPattern("^\\d+$", {
  description: "StartAt pagination cursor as a non-negative integer string.",
});
const pagination = s.object(
  {
    nextCursor: s.nullable(s.string({ description: "Cursor for the next page." })),
  },
  { required: ["nextCursor"], description: "Jira pagination metadata." },
);
const project = s.object(
  {
    id: s.string({ description: "Jira project ID." }),
    key: s.string({ description: "Jira project key." }),
    name: s.string({ description: "Jira project name." }),
    raw: objectSchema,
  },
  { additionalProperties: true, description: "Jira project." },
);
const issue = s.object(
  {
    id: s.string({ description: "Jira issue ID." }),
    key: s.string({ description: "Jira issue key." }),
    summary: s.string({ description: "Jira issue summary." }),
    fields: objectSchema,
    raw: objectSchema,
  },
  { additionalProperties: true, description: "Jira issue." },
);
const commentBody = s.union(
  [adfDocument, s.string({ description: "Plain text comment body (Jira Server/Data Center)." })],
  {
    description: "Jira comment body: an ADF document (Cloud) or plain text (Server/Data Center).",
  },
);
const comment = s.object(
  {
    id: s.string({ description: "Jira comment ID." }),
    body: commentBody,
    raw: objectSchema,
  },
  { additionalProperties: true, description: "Jira comment." },
);

const status = s.object(
  {
    id: s.string({ description: "Jira status ID." }),
    name: s.string({ description: "Jira status name." }),
  },
  { required: ["id", "name"], additionalProperties: true, description: "Jira status." },
);
const transition = s.object(
  {
    id: s.string({ description: "Jira transition ID." }),
    name: s.string({ description: "Jira transition name (not the target status)." }),
    to: status,
    raw: objectSchema,
  },
  { additionalProperties: true, description: "Jira workflow transition." },
);

const actions: JiraActionSource[] = [
  action(
    "list_projects",
    "read",
    "List Jira projects available to the connected Jira site.",
    jiraReadScopes,
    input({
      limit,
      cursor: startAtCursor,
      expand,
    }),
    object({ projects: s.array(project), pagination }),
  ),
  action(
    "get_project",
    "read",
    "Get one Jira project by project ID or key.",
    jiraReadScopes,
    input(
      {
        projectIdOrKey: s.string({ minLength: 1, description: "Jira project ID or key." }),
        expand,
      },
      ["projectIdOrKey"],
    ),
    object({ project }),
  ),
  action(
    "search_issues",
    "read",
    "Search Jira issues with JQL on the connected Jira site.",
    jiraReadScopes,
    input(
      {
        jql: s.string({ minLength: 1, description: "Jira Query Language string." }),
        limit,
        cursor: opaqueCursor,
        includeFields,
        expand,
      },
      ["jql"],
    ),
    object({ issues: s.array(issue), pagination }),
  ),
  action(
    "get_issue",
    "read",
    "Get one Jira issue by issue ID or key.",
    jiraReadScopes,
    input(
      {
        issueIdOrKey: s.string({ minLength: 1, description: "Jira issue ID or key." }),
        includeFields,
        expand,
      },
      ["issueIdOrKey"],
    ),
    object({ issue }),
  ),
  action(
    "create_issue",
    "write",
    "Create a Jira issue and return the normalized issue detail.",
    jiraWriteScopes,
    input(
      {
        projectKey: s.string({ minLength: 1, description: "Jira project key." }),
        projectId: s.string({ minLength: 1, description: "Jira project ID." }),
        issueTypeId: s.string({ minLength: 1, description: "Jira issue type ID." }),
        issueTypeName: s.string({ minLength: 1, description: "Jira issue type name." }),
        summary: s.string({ minLength: 1, description: "Jira issue summary." }),
        descriptionText: s.string({
          minLength: 1,
          description: "Plain text description converted to the connected deployment's document format.",
        }),
        description: adfDocument,
        labels: s.array(s.string({ minLength: 1 }), { minItems: 1, description: "Jira labels." }),
        assigneeAccountId: s.string({
          minLength: 1,
          description: "Assignee account ID for Jira Cloud or username for Jira Data Center/Server.",
        }),
        priorityId: s.string({ minLength: 1, description: "Jira priority ID." }),
        dueDate: s.date("Jira due date in YYYY-MM-DD format."),
        parentIssueKey: s.string({ minLength: 1, description: "Parent issue key for subtasks." }),
        extraFields: objectSchema,
      },
      ["summary"],
    ),
    object({ issue }),
  ),
  action(
    "list_issue_comments",
    "read",
    "List comments for one Jira issue.",
    jiraReadScopes,
    input(
      {
        issueIdOrKey: s.string({ minLength: 1, description: "Jira issue ID or key." }),
        limit,
        cursor: startAtCursor,
        expand,
      },
      ["issueIdOrKey"],
    ),
    object({ comments: s.array(comment), pagination }),
  ),
  action(
    "add_comment",
    "write",
    "Add a comment to one Jira issue.",
    jiraWriteScopes,
    input(
      {
        issueIdOrKey: s.string({ minLength: 1, description: "Jira issue ID or key." }),
        bodyText: s.string({
          minLength: 1,
          description: "Plain text comment body converted to the connected deployment's document format.",
        }),
        body: adfDocument,
      },
      ["issueIdOrKey"],
    ),
    object({ comment }),
  ),
  action(
    "list_transitions",
    "read",
    'List the workflow transitions available to one Jira issue from its current status. A transition\'s name is not its target status ("Work Complete" can lead to Done), so each carries the status it leads to.',
    jiraReadScopes,
    input({ issueIdOrKey: s.string({ minLength: 1, description: "Jira issue ID or key." }) }, ["issueIdOrKey"]),
    object({ issueIdOrKey: s.string({ description: "The issue asked about." }), transitions: s.array(transition) }),
  ),
  action(
    "transition_issue",
    "write",
    "Move one Jira issue through a workflow transition, by transition ID (or its exact name), and return the status the issue actually landed in, read back from Jira. A transition not available from the issue's current status is refused with the transitions that are.",
    jiraWriteScopes,
    input(
      {
        issueIdOrKey: s.string({ minLength: 1, description: "Jira issue ID or key." }),
        transitionId: s.string({
          minLength: 1,
          description: "Transition ID, as a string (from list_transitions). Takes precedence over transitionName.",
        }),
        transitionName: s.string({
          minLength: 1,
          description:
            "Exact transition name, used when no transitionId is given; must name exactly one available transition.",
        }),
      },
      ["issueIdOrKey"],
    ),
    object({
      issueIdOrKey: s.string({ description: "The issue moved." }),
      transition: s.object(
        {
          id: s.string({ description: "Transition ID applied." }),
          name: s.string({ description: "Transition name." }),
        },
        { required: ["id", "name"], description: "The transition applied." },
      ),
      status: status,
    }),
  ),
  action(
    "update_issue",
    "write",
    "Update fields of one Jira issue (summary, description, labels, priority, assignee) and return the issue read back from Jira. Labels replace the existing set; an empty labels array clears them. A null or empty assignee unassigns.",
    jiraWriteScopes,
    input(
      {
        issueIdOrKey: s.string({ minLength: 1, description: "Jira issue ID or key." }),
        summary: s.string({ minLength: 1, description: "Jira issue summary." }),
        description: adfDocument,
        descriptionText: s.string({
          minLength: 1,
          description: "Plain text description converted to the connected deployment's document format.",
        }),
        descriptionMarkdown: s.string({
          minLength: 1,
          description:
            "Simple markdown (# headings, - bullets, **bold**, `code`, paragraphs) converted to the connected deployment's document format.",
        }),
        labels: s.array(s.string({ minLength: 1 }), { description: "Jira labels; replaces the existing labels." }),
        priorityId: s.string({ minLength: 1, description: "Jira priority ID." }),
        assigneeAccountId: s.nullable(
          s.string({
            description:
              "Assignee account ID for Jira Cloud or username for Jira Data Center/Server. Null or empty unassigns.",
          }),
        ),
        notifyUsers: s.boolean({ description: "Whether Jira notifies watchers about the update." }),
      },
      ["issueIdOrKey"],
    ),
    object({
      issueIdOrKey: s.string({ description: "The issue updated." }),
      updatedFields: s.array(s.string({ description: "Jira field name sent in the update." })),
      issue,
    }),
  ),
];

export type JiraActionName =
  | "list_projects"
  | "get_project"
  | "search_issues"
  | "get_issue"
  | "create_issue"
  | "list_issue_comments"
  | "add_comment"
  | "list_transitions"
  | "transition_issue"
  | "update_issue";

export const jiraActions: ActionDefinition[] = actions.map((source) =>
  defineProviderAction(service, {
    name: source.name,
    operationType: source.operationType,
    description: source.description,
    requiredScopes: source.requiredScopes,
    providerPermissions: source.requiredScopes,
    inputSchema: source.inputSchema,
    outputSchema: source.outputSchema,
  }),
);

function action(
  name: JiraActionName,
  operationType: ActionDefinition["operationType"],
  description: string,
  requiredScopes: string[],
  inputSchema: JsonSchema,
  outputSchema: JsonSchema,
): JiraActionSource {
  return { name, operationType, description, requiredScopes, inputSchema, outputSchema };
}

function input(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return s.actionInput(properties, required, "The input payload for this action.");
}

function object(properties: Record<string, JsonSchema>): JsonSchema {
  return s.actionOutput(properties, "Jira action output.");
}
