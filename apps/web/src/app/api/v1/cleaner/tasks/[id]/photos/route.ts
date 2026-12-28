import { photoBody, photoItem, photoKept } from "@/server/clean-photos";
import { keepTaskPhoto } from "@/server/ops";
import { withPermission } from "@/server/with-permission";

interface Upload {
  taskId: string;
  itemKey: string | null;
  bytes: Uint8Array;
}

/** OPS-8: a photo from the cleaner app, `?item=<checklist item>`, the JPEG as the body. */
export const POST = withPermission.route<Upload>(
  "turnover:complete",
  {
    scope: "organization",
    narrows: ["own"],
    input: async (req, params) => ({
      taskId: String(params.id),
      itemKey: photoItem(req),
      bytes: await photoBody(req),
    }),
    subject: (i) => ({ kind: "turnover_task", id: i.taskId }),
    auditInput: (i) => ({ taskId: i.taskId, itemKey: i.itemKey, bytes: i.bytes.length }),
  },
  async (ctx, input) => photoKept(await keepTaskPhoto(ctx, input)),
);
