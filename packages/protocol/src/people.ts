import { z } from 'zod';
import { agentKinds } from './agent.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { idSchema } from './ids.js';
import { roleSchema } from './roles.js';

function peopleOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    /**
     * The people who may be named: everyone with a workspace role, and, for a project,
     * those with a role there. `handle` is null for a person who holds only project
     * roles. `role` is there only for a caller who holds `member.read`
     * the one that counts where the list was asked for, in the project
     * when one was named, else the workspace role, which a person who holds only project
     * roles does not have (null). No email addresses.
     */
    people: z.array(
      z.strictObject({
        userId: idSchema,
        name: text.always,
        handle: text.always.nullable(),
        role: roleSchema.nullable().optional(),
        /**
         * With `?project=`, for a caller who may change who tests a build there
         * (`build.testers`): whether the person may write notes in the project, and so
         * may be asked to test.
         */
        tests: z.boolean().optional(),
      }),
    ),
    /**
     * Agents by name. A name is a key, written `agent:<name>`, and is not wrapped.
     * `ownerUserId` and `disabled` are there only for a caller who holds `agent.read`.
     */
    agents: z.array(
      z.strictObject({
        id: idSchema,
        name: z.string(),
        kind: z.enum(agentKinds),
        ownerUserId: idSchema.optional(),
        disabled: z.boolean().optional(),
      }),
    ),
    parties: z.array(z.strictObject({ id: idSchema, name: text.always })),
  });
}

/**
 * `GET /workspaces/:ws/people`, under `people.read`: the names and
 * handles of people, and the names of agents and parties, with no email address. It is
 * what fills an owner field and names the holders on the Board and in Your turn.
 */
export const peopleSchema = peopleOf(personText);

export type People = z.infer<typeof peopleSchema>;

export const agentPeopleSchema = z.strictObject({ ...peopleOf(agentText).shape, ...noticeField });

export type AgentPeople = z.infer<typeof agentPeopleSchema>;

/** The query of `GET /workspaces/:ws/people` and `GET /workspaces/:ws/parties`: a project's slug or key. */
export const peopleQuerySchema = z.strictObject({
  project: z.string().min(1).max(40).optional(),
});

export type PeopleQuery = z.infer<typeof peopleQuerySchema>;
