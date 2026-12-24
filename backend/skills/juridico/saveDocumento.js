import { logger } from "../../observability/logger.js";
import { supabase } from "../../services/dbService.js";
import { logUsage } from "../../billing/ledger.engine.js";

export async function saveDocumento(documento, context, tokensUsed = 0) {
  const { userId, organizationId, tipo, area, sessionId } = context;

  const row = {
    organization_id: organizationId,
    user_id: userId,
    tipo,
    area,
    titulo: documento.titulo ?? `${tipo} — ${area ?? "geral"}`,
    content: documento,
    created_at: new Date().toISOString(),
  };
  if (sessionId) row.session_id = sessionId;

  const [docResult, usageResult] = await Promise.allSettled([
    supabase.from("legal_documents").insert(row).select("id").single(),
    logUsage({
      organizationId,
      userId,
      tokensUsed,
      model: "gpt-4o",
      endpoint: "/ai/juridico",
    }),
  ]);

  if (docResult.status === "rejected") logger.error("saveDocumento error:", docResult.reason?.message);
  if (usageResult.status === "rejected") logger.error("logUsage error:", usageResult.reason?.message);

  return docResult.status === "fulfilled" ? docResult.value?.data : null;
}
