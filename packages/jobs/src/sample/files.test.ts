import { describe, expect, it } from "vitest";
import { pictureTypeOf } from "@pms/core";
import { SAMPLE_CONVERSATIONS } from "./data.js";
import { SAMPLE_REFUSAL, SampleProvider } from "./provider.js";

describe("what sample guests send along (MSG-7, spec 12 §12.3b)", () => {
  const provider = new SampleProvider();
  const photos = SAMPLE_CONVERSATIONS.flatMap((c) => c.turns.flatMap((t) => t.photo ?? []));

  it("is there to be looked at, without asking anybody", async () => {
    expect(photos.length).toBeGreaterThan(0);
    for (const id of photos) {
      const file = await provider.downloadAttachment({ id });
      expect(pictureTypeOf(file.bytes), id).toBe(file.contentType);
      expect(file.bytes.length, id).toBeLessThan(20_000);
    }
  });

  it("nothing else is looked for", async () => {
    await expect(provider.downloadAttachment({ id: "attachments/1/a.jpg" })).rejects.toThrow(
      SAMPLE_REFUSAL,
    );
  });
});
