import { supabase } from "../../services/dbService.js";
import { chat } from "../../services/aiService.js";

export async function searchJurisprudencia(tema, tribunal, orgId) {
  // 1. Base local: org-specific + global seeds
  let query = supabase
    .from("legal_precedents")
    .select("tribunal, numero, ementa, data_julgamento")
    .ilike("ementa", `%${tema}%`)
    .limit(5);

  if (tribunal && tribunal !== "qualquer") query = query.eq("tribunal", tribunal);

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
      system: `Você é especialista em jurisprudência brasileira.
Cite precedentes reais e relevantes sobre o tema informado.
Retorne APENAS JSON puro — array com até 3 objetos:
[{
  "tribunal": "STJ",
  "numero": "REsp 1.234.567/SP",
  "ementa": "resumo da decisão em até 2 linhas",
  "data_julgamento": "2019",
  "relevancia": "por que este precedente se aplica"
}]
Cite apenas decisões reais. Se não souber com certeza, omita.`,
      user: `Tema: ${tema} | Tribunal preferido: ${tribunal ?? "qualquer"}`,
      temperature: 0,
    });

    return JSON.parse(raw.replace(/```json|```/g, "").trim());
  } catch {
    return [];
  }
}
