import { z } from "zod";

export const visitProcedureSchema = z.object({
  title: z.string().trim().min(1).max(200),
  formula: z.string().max(500).optional(),
  details: z.string().max(2000).optional(),
  serviceName: z.string().max(200).optional(),
  professionalName: z.string().max(200).optional(),
});
