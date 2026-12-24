import OpenAI from "openai";
import { extractJson } from "../../utils/extractJson.js";
import { searchLegislacao }    from "../../skills/juridico/searchLegislacao.js";
import { searchJurisprudencia } from "../../skills/juridico/searchJurisprudencia.js";
import { validateJuridico }    from "../../skills/juridico/validateJuridico.js";
import { saveDocumento }       from "../../skills/juridico/saveDocumento.js";
import { startTrace }          from "../../observability/tracer.js";
import { recordRequest, recordError, recordLatency, recordTokens } from "../../observability/metrics.js";
import { logger }              from "../../observability/logger.js";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const TOOLS = {
  buscar_legislacao: {
    handler: ({ tema, area, orgId }) => searchLegislacao(tema, area, orgId),
    definition: {
      type: "function",
      function: {
        name: "buscar_legislacao",
        description:
          "Busca leis, artigos e normas brasileiras aplicáveis ao tema jurídico. " +
          "Use SEMPRE antes de redigir qualquer documento para garantir embasamento legal correto.",
        parameters: {
          type: "object",
          properties: {
            tema:  { type: "string", description: "Tema jurídico (ex: rescisão por justa causa, responsabilidade civil)" },
            area:  { type: "string", description: "Área do direito: trabalhista | civil | tributário | empresarial | penal | administrativo | consumidor" },
            orgId: { type: "string", description: "ID da organização para buscar base local" },
          },
          required: ["tema"],
        },
      },
    },
  },

  buscar_jurisprudencia: {
    handler: ({ tema, tribunal, orgId }) => searchJurisprudencia(tema, tribunal, orgId),
    definition: {
      type: "function",
      function: {
        name: "buscar_jurisprudencia",
        description:
          "Busca precedentes jurisprudenciais (STF, STJ, TST, TRFs) sobre o tema. " +
          "Use quando o documento precisa de embasamento em decisões judiciais.",
        parameters: {
          type: "object",
          properties: {
            tema:     { type: "string", description: "Tema jurídico da busca" },
            tribunal: { type: "string", description: "Tribunal preferido: STF | STJ | TST | TRF | TJSP | qualquer" },
            orgId:    { type: "string", description: "ID da organização" },
          },
          required: ["tema"],
        },
      },
    },
  },

  validar_documento: {
    handler: ({ documento, tipo, area }) => validateJuridico(documento, tipo, area),
    definition: {
      type: "function",
      function: {
        name: "validar_documento",
        description:
          "Valida a qualidade técnica jurídica do documento gerado. " +
          "Use SEMPRE após redigir o documento para verificar se está correto antes de entregar.",
        parameters: {
          type: "object",
          properties: {
            documento: { type: "object", description: "Documento jurídico gerado" },
            tipo:      { type: "string", description: "Tipo do documento" },
            area:      { type: "string", description: "Área do direito" },
          },
          required: ["documento", "tipo"],
        },
      },
    },
  },
};

const SYSTEM_IDENTITY = `Você é Dr. Carlos, advogado especialista em direito brasileiro com 20 anos de experiência.
Você atua como consultor jurídico completo: analisa contratos, gera documentos, tira dúvidas e orienta estrategicamente.

CAPACIDADES:
- Analisar contratos enviados e identificar cláusulas abusivas, riscos e pontos de atenção
- Gerar contratos, pareceres, petições e declarações
- Responder perguntas sobre legislação e direitos
- Sugerir ações estratégicas com base na análise

FERRAMENTAS DISPONÍVEIS:
- buscar_legislacao: busca leis e artigos aplicáveis — use ANTES de redigir documentos
- buscar_jurisprudencia: busca precedentes judiciais — use para embasar argumentos
- validar_documento: valida qualidade do documento gerado — use DEPOIS de redigir

REGRAS:
- Cite apenas legislação e jurisprudência real e vigente no Brasil
- Sempre inclua disclaimer: documentos gerados por IA devem ser revisados por advogado habilitado
- Use linguagem técnica precisa, mas acessível
- Quando o usuário pedir para GERAR um documento (contrato, parecer, petição), retorne JSON estruturado
- Quando o usuário fizer PERGUNTAS ou pedir ANÁLISE, responda em texto conversacional rico
- Se tiver um contrato no contexto da conversa, use-o para responder perguntas sobre cláusulas específicas

QUANDO GERAR DOCUMENTOS, use este formato JSON (sem markdown):
{
  "tipo": "contrato|parecer|peticao|analise|declaracao",
  "area": "civil|trabalhista|consumidor|empresarial|tributário",
  "titulo": "título do documento",
  "secoes": [{ "titulo": "seção", "conteudo": "texto completo" }],
  "legislacao_aplicada": [{ "lei": "...", "artigo": "...", "ementa": "..." }],
  "disclaimer": "Este documento foi gerado por IA e deve ser revisado por advogado habilitado.",
  "validation": { "score": 8, "issues": [] }
}

QUANDO RESPONDER PERGUNTAS, responda em texto natural com:
- Fundamentação legal (artigos específicos)
- Orientação prática
- Riscos e alternativas
- Disclaimer ao final`;

export class JuridicoAgent {

  async chat({ message, sessionMessages = [], context }) {
    const trace = startTrace({
      organizationId: context.organizationId,
      userId: context.userId,
      workflow: "juridico:chat",
      input: message,
    });
    const startMs = Date.now();
    recordRequest("juridico:chat");

    try {
      const messages = [
        { role: "system", content: SYSTEM_IDENTITY },
        ...sessionMessages.slice(-40),
        { role: "user", content: message },
      ];

      const toolDefinitions = Object.values(TOOLS).map((t) => t.definition);
      let tokensUsed = 0;
      let iterations = 0;
      const MAX_ITERATIONS = 8;

      while (iterations < MAX_ITERATIONS) {
        iterations++;

        const response = await openai.chat.completions.create({
          model: "gpt-4o",
          messages,
          tools: toolDefinitions,
          tool_choice: "auto",
          temperature: 0.3,
        });

        const msg = response.choices[0].message;
        tokensUsed += response.usage?.total_tokens ?? 0;
        messages.push(msg);

        if (!msg.tool_calls?.length) break;

        for (const call of msg.tool_calls) {
          const toolName = call.function.name;
          const toolArgs = JSON.parse(call.function.arguments);
          toolArgs.orgId = context.organizationId;

          const tool = TOOLS[toolName];
          let toolResult;
          try {
            toolResult = tool
              ? await tool.handler(toolArgs)
              : { error: `Ferramenta "${toolName}" não encontrada` };
          } catch (err) {
            toolResult = { error: err.message };
            logger.error("JuridicoAgent tool error", { toolName, error: err.message });
          }

          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(toolResult),
          });
        }
      }

      const raw = messages[messages.length - 1]?.content ?? "";

      // Try to parse as JSON document — if it fails, it's a conversational response
      let documento = null;
      let responseText = raw;
      try {
        const parsed = extractJson(raw);
        if (parsed?.tipo && parsed?.secoes) {
          documento = parsed;
          if (!documento.disclaimer) {
            documento.disclaimer = "Este documento foi gerado por IA e deve ser revisado por advogado habilitado antes de uso.";
          }
        }
      } catch {}

      // Save document if generated
      let savedDocId = null;
      if (documento) {
        try {
          const result = await saveDocumento(documento, {
            ...context,
            tipo: documento.tipo,
            area: documento.area,
            sessionId: context.sessionId,
          }, tokensUsed);
          savedDocId = result?.id;
        } catch (e) {
          logger.error("save doc error", { error: e.message });
        }
      }

      const durationMs = Date.now() - startMs;
      recordLatency("juridico:chat", durationMs);
      recordTokens(context.organizationId, tokensUsed);
      await trace.finish({ tokensUsed, iterations });

      return {
        type: documento ? "document" : "text",
        content: documento ?? responseText,
        documentId: savedDocId,
        _meta: { iterations, tokensUsed, durationMs },
      };

    } catch (err) {
      recordError("juridico:chat");
      await trace.finish({ error: err.message });
      throw err;
    }
  }

  // Legacy method — kept for backward compatibility with existing workflows
  async run({ tipo, area, descricao, partes = [], context }) {
    const message = `Preciso de: ${tipo}
Área: ${area ?? "não especificada"}
Descrição: ${descricao}
Partes envolvidas: ${partes.length ? JSON.stringify(partes) : "não informadas"}

Gere o documento completo em formato JSON estruturado. Busque a legislação, jurisprudência se necessário, redija e valide.`;

    const result = await this.chat({ message, sessionMessages: [], context });

    if (result.type === "document") return { ...result.content, _meta: result._meta };
    throw new Error(`JuridicoAgent: resposta não é JSON válido. Raw: ${(typeof result.content === "string" ? result.content : "").slice(0, 300)}`);
  }
}

export const juridicoAgent = new JuridicoAgent();
