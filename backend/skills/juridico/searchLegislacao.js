import { supabase } from "../../services/dbService.js";
import { chat } from "../../services/aiService.js";

export async function searchLegislacao(tema, area, orgId) {
  // 1. Base local: org-specific + global seeds (organization_id IS NULL)
  let query = supabase
    .from("legal_references")
    .select("lei, artigo, ementa, tipo")
    .ilike("ementa", `%${tema}%`)
    .limit(8);

  if (area) query = query.eq("area", area);

  // Filter: belongs to this org OR is a global seed
  if (orgId) {
    query = query.or(`organization_id.eq.${orgId},organization_id.is.null`);
  } else {
    query = query.is("organization_id", null);
  }

  const { data } = await query;
  if (data?.length > 0) return data;

  // 2. Fallback via IA
  try {
    const raw = await chat({
      system: `Você é especialista em direito brasileiro.
Liste as principais leis e artigos aplicáveis ao tema informado.
Retorne APENAS JSON puro — array com até 5 objetos:
[{
  "lei": "Lei nº 10.406/2002 — Código Civil",
  "artigo": "Art. 421",
  "ementa": "Liberdade de contratar — função social do contrato",
  "tipo": "federal"
}]
IMPORTANTE: cite apenas legislação real e vigente no Brasil.`,
      user: `Tema: ${tema} | Área: ${area ?? "geral"}`,
      temperature: 0,
    });

    return JSON.parse(raw.replace(/```json|```/g, "").trim());
  } catch {
    return [];
  }
}
