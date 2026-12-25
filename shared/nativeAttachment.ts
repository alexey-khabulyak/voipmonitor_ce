import { z } from 'zod'

// Keep the encoded file plus the largest comment below a 1 MiB request.
export const attachmentLimit=700*1024
export const attachmentInput=z.strictObject({
  name:z.string().min(1).max(255).regex(/^[^\p{Cc}\p{Cf}<>:"'|?*&/\\]+$/u)
    .refine(name=>name===name.trim() && !/^\.+$/.test(name) && !/[\ud800-\udfff]/.test(name)),
  data:z.string().min(4).max(4*Math.ceil(attachmentLimit/3)).regex(/^[A-Za-z0-9+/]+={0,2}$/),
})
export type AttachmentInput=z.infer<typeof attachmentInput>
