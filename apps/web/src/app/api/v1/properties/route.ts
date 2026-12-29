import { z } from "zod";
import type { PropertyInput } from "@pms/core";
import { DrizzlePropertyRepository } from "@pms/db";
import { withPermission } from "@/server/with-permission";
import { newProperty } from "@/server/new-property";
import { propertyInputSchema } from "@/api/schemas";

export const GET = withPermission.route(
  "property:read",
  { scope: "organization", audit: false, input: () => ({}) },
  async (ctx) => Response.json(await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list()),
);

const bodySchema = propertyInputSchema.omit({ templateId: true });

export const POST = withPermission.route<z.infer<typeof bodySchema>>(
  "property:create",
  {
    scope: "organization",
    input: async (req) => bodySchema.parse(await req.json()),
    subject: (b) => ({ kind: "property", id: b.title }),
  },
  async (ctx, body) => {
    const made = await newProperty(ctx, body as PropertyInput);
    return Response.json(
      {
        ...made.property,
        roomTypes: made.roomTypes.length,
        ratePlans: made.ratePlans.length,
        units: made.units.length,
      },
      { status: 201 },
    );
  },
);
