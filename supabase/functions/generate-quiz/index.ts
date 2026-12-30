import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function mimeForExtension(ext: string): string {
  const map: Record<string, string> = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    txt: "text/plain",
    md: "text/markdown",
    rtf: "application/rtf",
    odt: "application/vnd.oasis.opendocument.text",
    odp: "application/vnd.oasis.opendocument.presentation",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    csv: "text/csv",
    tsv: "text/tab-separated-values",
    html: "text/html",
    htm: "text/html",
    json: "application/json",
    xml: "application/xml",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
  };
  return map[ext] || "application/octet-stream";
}

const supportedExtensions = new Set([
  "pdf", "doc", "docx", "ppt", "pptx", "txt", "md", "rtf", "odt", "odp",
  "xls", "xlsx", "csv", "tsv", "html", "htm", "json", "xml", "jpg", "jpeg", "png", "webp", "gif",
]);

const quizSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string" },
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          topic: { type: "string" },
          question: { type: "string" },
          kind: { type: "string", enum: ["multiple_choice", "true_false", "clinical_case"] },
          options: { type: "array", items: { type: "string" } },
          correct_index: { type: "integer" },
          explanation: { type: "string" },
          source_reference: { type: "string" },
        },
        required: ["topic", "question", "kind", "options", "correct_index", "explanation", "source_reference"],
      },
    },
  },
  required: ["title", "questions"],
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);

  try {
    // Authenticate the caller with their Supabase user access token.
    // The gateway's legacy JWT check is disabled in the dashboard; user auth
    // remains mandatory here and RLS is enforced by using the anon/publishable key.
    const authorization = req.headers.get("Authorization") || "";
    const accessToken = authorization.replace(/^Bearer\\s+/i, "").trim();
    if (!accessToken) return json({ error: "Falta el token de sesión. Cierra e inicia sesión nuevamente en MedStudy." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    if (!supabaseUrl || !supabaseKey) {
      return json({ error: "Falta la configuración interna de Supabase (SUPABASE_URL / SUPABASE_ANON_KEY)." }, 503);
    }

    const supabase = createClient(supabaseUrl, supabaseKey, {
      global: { headers: { Authorization: "Bearer " + accessToken } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const { data: userData, error: userError } = await supabase.auth.getUser(accessToken);
    if (userError || !userData?.user?.id) {
      return json({ error: "La sesión de MedStudy no es válida o ha caducado. Cierra sesión y vuelve a entrar." }, 401);
    }

    const userId = userData.user.id;
    const openAiKey = Deno.env.get("OPENAI_API_KEY");
    if (!openAiKey) return json({ error: "Falta configurar OPENAI_API_KEY en Supabase → Edge Functions → Secrets." }, 503);

    const body = await req.json();
    const materialId = String(body.material_id || "");
    const requestedCount = Number(body.question_count || 10);
    const count = Math.min(40, Math.max(1, Math.floor(requestedCount)));
    const questionTypes = Array.isArray(body.question_types) ? body.question_types : ["multiple", "truefalse"];
    const difficulty = String(body.difficulty || "Mixto").slice(0, 80);
    const language = String(body.language || "Automático — según el idioma de origen").slice(0, 80);
    const course = String(body.course || "Medicina").slice(0, 120);
    const focus = String(body.focus || "").slice(0, 1200);

    if (!materialId) return json({ error: "No se recibió el identificador del material." }, 400);
    const unsupportedTypes = questionTypes.filter((t: string) => !["multiple", "truefalse", "clinical"].includes(t));
    if (unsupportedTypes.length) {
      return json({ error: "Por ahora están disponibles opción múltiple, verdadero/falso y casos clínicos. Desmarca los formatos que figuran como próximos." }, 400);
    }

    const { data: material, error: materialError } = await supabase
      .from("study_materials")
      .select("id,user_id,title,source_type,storage_path,mime_type,size_bytes,text_content,course")
      .eq("id", materialId)
      .eq("user_id", userId)
      .single();

    if (materialError || !material) return json({ error: "No se encontró el material en tu biblioteca privada." }, 404);

    let contentPart: Record<string, unknown>;
    let fileName = material.title || "material";
    if (material.source_type === "text") {
      const text = String(material.text_content || "").trim();
      if (!text) return json({ error: "El material de texto está vacío." }, 400);
      if (text.length > 120000) return json({ error: "El texto supera el límite de análisis de 120 000 caracteres. Divide el material en partes." }, 413);
      contentPart = { type: "input_text", text: "CONTENIDO DEL MATERIAL:\\n" + text };
    } else {
      if (!material.storage_path || !material.storage_path.startsWith(userId + "/")) {
        return json({ error: "La ruta del archivo no es válida para esta cuenta." }, 403);
      }
      if (Number(material.size_bytes || 0) > 20 * 1024 * 1024) {
        return json({ error: "El archivo supera el límite actual de 20 MB." }, 413);
      }

      const { data: blob, error: downloadError } = await supabase.storage
        .from("medical-materials")
        .download(material.storage_path);
      if (downloadError || !blob) return json({ error: "No se pudo descargar el archivo privado: " + (downloadError?.message || "archivo no disponible") }, 400);

      const ext = fileName.split(".").pop()?.toLowerCase() || "";
      if (!supportedExtensions.has(ext)) {
        return json({ error: "Formato no compatible todavía. Usa PDF, DOC/DOCX, PPT/PPTX, XLS/XLSX, CSV, TXT, imágenes u otro formato compatible de la lista." }, 415);
      }

      const bytes = new Uint8Array(await blob.arrayBuffer());
      const base64 = bytesToBase64(bytes);
      const mime = material.mime_type && material.mime_type !== "application/octet-stream" ? material.mime_type : (mimeForExtension(ext) !== "application/octet-stream" ? mimeForExtension(ext) : (blob.type || "application/octet-stream"));
      const dataUrl = "data:" + mime + ";base64," + base64;

      if (["jpg", "jpeg", "png", "webp", "gif"].includes(ext)) {
        contentPart = { type: "input_image", image_url: dataUrl, detail: "high" };
      } else {
        contentPart = { type: "input_file", filename: fileName, file_data: dataUrl, ...(ext === "pdf" ? { detail: "high" } : {}) };
      }
    }

    const kindInstructions = [
      questionTypes.includes("multiple") ? "multiple_choice" : null,
      questionTypes.includes("truefalse") ? "true_false" : null,
      questionTypes.includes("clinical") ? "clinical_case" : null,
    ].filter(Boolean);

    const prompt = `Eres MedStudy, un evaluador académico experto en ciencias de la salud. Analiza EXCLUSIVAMENTE el material adjunto o el texto incluido y crea exactamente ${count} preguntas originales para un estudiante universitario de Medicina.

ASIGNATURA: ${course}
DIFICULTAD: ${difficulty}
IDIOMA: ${language}
FORMATOS PERMITIDOS: ${kindInstructions.join(", ") || "multiple_choice, true_false"}
INSTRUCCIONES ADICIONALES: ${focus || "Ninguna"}

REGLAS DE CALIDAD:
1. Basa las preguntas en el material suministrado. No inventes que un dato aparece en una diapositiva o página si no puedes identificarlo.
2. Evalúa comprensión y razonamiento, no solo reconocimiento de frases.
3. Para multiple_choice y clinical_case, produce exactamente 4 alternativas plausibles y una sola respuesta correcta. correct_index es el índice 0-3.
4. Para true_false, options debe ser exactamente ["Verdadero","Falso"] y correct_index debe ser 0 o 1.
5. Los casos clínicos deben ser escenarios docentes ficticios y prudentes que apliquen mecanismos descritos en el material; no los presentes como consejo para tratar pacientes reales.
6. Cada explicación debe justificar la respuesta y corregir la confusión principal de manera breve.
7. source_reference debe indicar página, diapositiva, sección o tema cuando sea identificable; si no, escribe "Material proporcionado".
8. Evita duplicados, preguntas ambiguas y varias alternativas defendibles.
9. Alterna los temas del documento para cubrirlo de forma equilibrada. No introduzcas temas no relacionados.
10. Devuelve únicamente el JSON exigido por el esquema.`;

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + openAiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        input: [{
          role: "user",
          content: [contentPart, { type: "input_text", text: prompt }],
        }],
        text: {
          format: {
            type: "json_schema",
            name: "medstudy_quiz",
            strict: true,
            schema: quizSchema,
          },
        },
        max_output_tokens: Math.min(15000, 900 + count * 300),
      }),
    });

    const openAiData = await response.json();
    if (!response.ok) {
      const message = openAiData?.error?.message || "OpenAI no pudo procesar el material.";
      return json({ error: "Error de OpenAI: " + message }, response.status === 429 ? 429 : 502);
    }

    const outputText = (openAiData.output || [])
      .flatMap((item: any) => item.content || [])
      .filter((part: any) => part.type === "output_text")
      .map((part: any) => part.text)
      .join("\n");

    if (!outputText) return json({ error: "La IA no devolvió un cuestionario. Prueba con otro documento o reduce la cantidad." }, 502);

    let result;
    try {
      result = JSON.parse(outputText);
    } catch {
      return json({ error: "La respuesta de IA no llegó en un formato que se pueda leer. Inténtalo otra vez." }, 502);
    }

    if (!Array.isArray(result.questions) || result.questions.length !== count) {
      return json({ error: "La IA no generó la cantidad exacta solicitada. Vuelve a intentarlo." }, 502);
    }

    const normalized = result.questions.map((q: any, index: number) => {
      const expected = q.kind === "true_false" ? 2 : 4;
      if (!Array.isArray(q.options) || q.options.length !== expected) {
        throw new Error("La pregunta " + (index + 1) + " no tiene el número correcto de alternativas.");
      }
      if (!kindInstructions.includes(q.kind)) throw new Error("La pregunta " + (index + 1) + " no respeta los tipos seleccionados.");
      if (!Number.isInteger(q.correct_index) || q.correct_index < 0 || q.correct_index >= expected) {
        throw new Error("La pregunta " + (index + 1) + " no tiene una respuesta válida.");
      }
      return {
        topic: String(q.topic || course),
        question: String(q.question || ""),
        type: String(q.kind),
        options: q.options.map((o: unknown) => String(o)),
        correct_answer: q.correct_index,
        explanation: String(q.explanation || ""),
        source_reference: String(q.source_reference || material.title),
      };
    });

    return json({
      title: String(result.title || "Cuestionario de " + course),
      material: { id: material.id, title: material.title },
      questions: normalized,
    });
  } catch (error) {
    console.error("generate-quiz error:", error);
    return json({ error: error instanceof Error ? error.message : "Error inesperado al generar el cuestionario." }, 500);
  }
});
