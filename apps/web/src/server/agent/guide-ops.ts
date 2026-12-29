import { z } from "zod";
import {
  GUEST_LANGUAGES,
  GUIDE_SECTIONS,
  guideSectionSpec,
  pickGuide,
  sectionWritten,
  withoutEnding,
  withSection,
  type GuideSection,
  type GuideSectionKind,
} from "@pms/core";
import { DrizzleGuideRepository, DrizzlePropertyRepository } from "@pms/db";
import { container } from "../container";
import { HttpProblem, notFound } from "../errors";
import { byProperty, id, op } from "./op";

/**
 * The guest guide for the host's assistant (spec 04 §4.7a, spec 10 §10.6b): "the iron is in the
 * hall" is said once, and the next guest who asks has the answer at once (spec 09 §9.2b).
 */

const KINDS = GUIDE_SECTIONS.map((s) => s.kind) as [GuideSectionKind, ...GuideSectionKind[]];
/** As long as a part of a guide that a guest still reads on a phone. */
const MOST = 6_000;
const field = z.string().trim().max(200).optional();

const read = (s: GuideSection | undefined) => ({
  text: s?.body ?? "",
  ...(Object.keys(s?.fields ?? {}).length > 0 ? { fields: s!.fields } : {}),
});

export const writeInGuide = op({
  name: "write_in_guide",
  title: "Write in the guest guide",
  description:
    "Write a line into a property's guest guide, which guests read on their page and which answers their questions: 'The iron is in the hall cupboard.' An answer quotes the sentence that names the thing, so write short, complete sentences, each about one thing, as a guest should read them, and only what the host told you. The line goes below what the section says; instead: true replaces its whole text. First call it without confirm: it saves nothing and shows the section `now` and as it `then` reads. With confirm true it is saved, and guests read it at once if the guide in that language is published. otherLanguages names the guides that do not say it yet: write it there too, in their language. Codes for doors and lockboxes never go in here: the host sets them on the page 'How guests get in'.",
  permission: "property:publish_content",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  redact: ["wifi"],
  schema: z.object({
    propertyId: id,
    section: z
      .enum(KINDS)
      .describe(
        "arrival: the way there and in; amenities: what the place has and how it works; heating: also hot water and air conditioning; local_tips: what is around",
      ),
    text: z.string().trim().max(2_000).optional().describe("What to write, in `language`"),
    instead: z.boolean().default(false).describe("true: in place of the section's whole text"),
    wifi: z
      .object({ name: field, password: field })
      .optional()
      .describe("Only for the section wifi: the network and its password"),
    emergencyPhone: field.describe("Only for the section emergency: whom to call"),
    language: z
      .enum(GUEST_LANGUAGES)
      .optional()
      .describe("Which guide; leave it out for the one guests read when theirs is not written"),
    confirm: z.boolean().default(false).describe("false: only show how it would read. true: save"),
  }),
  looks: (i) => !i.confirm,
  rest: { method: "PUT", path: "/api/v1/properties/{id}/guide", idKey: "propertyId" },
  run: async (ctx, i) => {
    const place = (await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).get(i.propertyId))
      ?.property;
    if (!place) throw notFound();
    const fields = {
      ...(i.section === "wifi" ? i.wifi : {}),
      ...(i.section === "emergency" && i.emergencyPhone ? { phone: i.emergencyPhone } : {}),
    };
    const given = Object.entries(fields).filter(([, v]) => v !== undefined);
    if (!i.text && !i.instead && given.length === 0)
      throw new HttpProblem(
        422,
        "nothing_to_write",
        "Nothing to write",
        "Give text, or wifi for the section wifi, or emergencyPhone for the section emergency",
      );

    const guides = new DrizzleGuideRepository(ctx.tx, ctx.orgId);
    const written = (await guides.forProperty(place.id)).filter((g) =>
      g.sections.some(sectionWritten),
    );
    const read1st = written.filter((g) => g.published);
    const language =
      i.language ?? pickGuide(read1st.length > 0 ? read1st : written, "en")?.locale ?? "en";
    const guide = await guides.get(place.id, language);
    const now = guide?.sections.find((s) => s.kind === i.section);
    const spec = guideSectionSpec(i.section)!;
    // told twice, the guide says it once
    const there = `\n${now?.body ?? ""}\n`.includes(`\n${i.text ?? ""}\n`);
    const then: GuideSection = {
      ...now,
      kind: spec.kind,
      body: i.instead
        ? (i.text ?? "")
        : [now?.body, there ? "" : i.text].filter(Boolean).join("\n"),
      fields: { ...now?.fields, ...Object.fromEntries(given) },
    };
    if (then.body.length > MOST)
      throw new HttpProblem(
        422,
        "too_long",
        `This section would be longer than ${String(MOST)} characters`,
        "Replace its text with a shorter one: instead true",
      );
    if (i.confirm)
      await guides.save(
        place.id,
        language,
        { sections: withSection(guide?.sections, then) },
        // a key is nobody among the people
        ctx.actor.type === "user" ? ctx.userId : null,
      );
    const base = withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/");
    return {
      saved: i.confirm,
      propertyId: place.id,
      property: place.title,
      section: spec.kind,
      language,
      now: read(now),
      then: read(then),
      published: guide?.published ?? false,
      otherLanguages: written.map((g) => g.locale).filter((l) => l !== language),
      // until the host publishes it, no guest reads it and no answer quotes it
      link: `${base}/properties/${place.id}/guide?locale=${language}&section=${spec.kind}`,
    };
  },
});

export const GUIDE_OPS = [writeInGuide] as const;
