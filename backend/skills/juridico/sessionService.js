import { supabase } from "../../services/dbService.js";
import { logger } from "../../observability/logger.js";

export async function createSession(organizationId, userId, title = "Nova consulta") {
  const { data, error } = await supabase
    .from("legal_sessions")
    .insert({ organization_id: organizationId, user_id: userId, title })
    .select("id, title, created_at")
    .single();

  if (error) throw new Error(`createSession: ${error.message}`);
  return data;
}

export async function getSession(sessionId, organizationId) {
  const { data, error } = await supabase
    .from("legal_sessions")
    .select("*")
    .eq("id", sessionId)
    .eq("organization_id", organizationId)
    .single();

  if (error) return null;
  return data;
}

export async function listSessions(organizationId, userId) {
  const { data, error } = await supabase
    .from("legal_sessions")
    .select("id, title, status, created_at, updated_at")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .eq("status", "active")
    .order("updated_at", { ascending: false })
    .limit(30);

  if (error) {
    logger.error("listSessions error", { error: error.message });
    return [];
  }
  return data ?? [];
}

export async function appendMessages(sessionId, newMessages) {
  const { data: session } = await supabase
    .from("legal_sessions")
    .select("messages")
    .eq("id", sessionId)
    .single();

  const existing = session?.messages ?? [];
  const updated = [...existing, ...newMessages];

  // Keep last 50 messages to avoid token overflow
  const trimmed = updated.length > 50 ? updated.slice(-50) : updated;

  const { error } = await supabase
    .from("legal_sessions")
    .update({ messages: trimmed, updated_at: new Date().toISOString() })
    .eq("id", sessionId);

  if (error) logger.error("appendMessages error", { error: error.message });
}

export async function updateSessionTitle(sessionId, title) {
  await supabase
    .from("legal_sessions")
    .update({ title, updated_at: new Date().toISOString() })
    .eq("id", sessionId);
}

export async function linkDocumentToSession(sessionId, documentId) {
  const { data } = await supabase
    .from("legal_sessions")
    .select("documents_generated")
    .eq("id", sessionId)
    .single();

  const docs = data?.documents_generated ?? [];
  if (!docs.includes(documentId)) {
    docs.push(documentId);
    await supabase
      .from("legal_sessions")
      .update({ documents_generated: docs })
      .eq("id", sessionId);
  }
}

export async function listDocuments(organizationId, userId) {
  const { data, error } = await supabase
    .from("legal_documents")
    .select("id, tipo, area, titulo, created_at, session_id")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) return [];
  return data ?? [];
}

export async function getDocument(docId, organizationId) {
  const { data } = await supabase
    .from("legal_documents")
    .select("*")
    .eq("id", docId)
    .eq("organization_id", organizationId)
    .single();
  return data;
}
