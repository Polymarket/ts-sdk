import { z } from 'zod';
import { EpochMillisecondsToIsoDateTimeStringSchema } from '../shared';

const NumericSportsResultSchema = z.object({
  gameId: z.number().int(),
  sportradarGameId: z.string().nullish(),
  slug: z.string().nullish(),
  leagueAbbreviation: z.string(),
  homeTeam: z.string().nullish(),
  awayTeam: z.string().nullish(),
  status: z.string(),
  live: z.boolean(),
  ended: z.boolean(),
  score: z.string(),
  period: z.string().nullish(),
  elapsed: z.string().nullish(),
  finishedTimestamp: EpochMillisecondsToIsoDateTimeStringSchema.nullish(),
  finished_timestamp: EpochMillisecondsToIsoDateTimeStringSchema.nullish(),
  turn: z.string().nullish(),
  liveState: z.record(z.string(), z.unknown()).nullish(),
});

const SlugSportsResultSchema = NumericSportsResultSchema.partial().extend({
  gameId: z.null().optional(),
  slug: z
    .string()
    .refine(
      (slug) => slug.trim().length > 0,
      'Expected a non-empty event slug',
    ),
  leagueAbbreviation: z.string().nullish(),
  status: z.string().nullish(),
  live: z.boolean().nullish(),
  ended: z.boolean().nullish(),
  score: z.string().nullish(),
});

const SportsResultPayloadSchema = z
  .union([NumericSportsResultSchema, SlugSportsResultSchema])
  .transform(({ finishedTimestamp, finished_timestamp, ...rest }) => ({
    ...rest,
    finishedAt: finishedTimestamp ?? finished_timestamp,
  }));

export const SportsResultEventSchema = SportsResultPayloadSchema.transform(
  (payload) => {
    return {
      // Normalize to the shared subscription event envelope so mixed-stream
      // consumers can discriminate by `event.topic` and `event.type`.
      topic: 'sports' as const,
      type: 'sport_result' as const,
      payload,
    };
  },
);

/** A score update identified by its numeric game ID or event slug. */
export type SportsEvent = z.infer<typeof SportsResultEventSchema>;
