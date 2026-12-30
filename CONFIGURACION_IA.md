# Activar la generación de cuestionarios con IA en MedStudy

El código de la aplicación y la Edge Function ya están en este repositorio. Para que la IA quede operativa en producción, hay que desplegar la función en Supabase y añadir la clave privada de OpenAI como secreto.

## 1. Crear una clave de OpenAI

1. Abre https://platform.openai.com/api-keys.
2. Crea una clave de API para MedStudy.
3. Asegúrate de tener facturación o crédito API habilitado. La suscripción de ChatGPT no incluye automáticamente el consumo de la API.
4. No publiques ni compartas la clave.

## 2. Guardar el secreto en Supabase

1. Abre el proyecto Supabase que usa MedStudy.
2. Entra en **Edge Functions → Secrets** (o **Project Settings → Edge Function Secrets**).
3. Añade un secreto con este nombre exacto: `OPENAI_API_KEY`.
4. Pega como valor tu clave de OpenAI y guarda.

La clave no se pone en `index.html`, `supabase-config.js` ni en GitHub. La nueva clave debe mantenerse privada; si se mostró en una captura o se pegó en un chat, revócala y crea otra.

## 3. Desplegar la Edge Function

1. En Supabase, abre **Edge Functions**.
2. Selecciona **Deploy a new function → Via Editor**.
3. Nombra la función exactamente `generate-quiz`.
4. Abre este archivo del repositorio y copia todo su contenido en el editor de Supabase:
   `supabase/functions/generate-quiz/index.ts`
5. En las opciones de despliegue, desactiva **Verify JWT with legacy secret** para esta función. La función no queda abierta: el código exige `Authorization: Bearer <access_token>`, valida el token con `supabase.auth.getUser(accessToken)` y consulta Storage/Database con el token del usuario y la clave pública de Supabase, por lo que RLS sigue aplicándose.

También puedes desplegarla con Supabase CLI desde la raíz del repositorio: inicia sesión con `supabase login`, vincula el proyecto con `supabase link --project-ref cywpojyhsbfzrcsfpybk` y ejecuta `supabase functions deploy generate-quiz`.

## 4. Actualizar los tipos de archivo de Storage

En Supabase abre **SQL Editor → New query** y ejecuta una vez el contenido de:

`supabase/migrations/20261229_expand_medical_materials_bucket.sql`

Esto amplía los MIME types admitidos por el bucket privado `medical-materials`. No elimina archivos existentes ni cambia las políticas RLS.

## 5. Probar MedStudy

1. Abre https://joseabrahamepifaniohuachacaflo-hue.github.io/medstudy/.
2. Inicia sesión.
3. En Biblioteca, sube un PDF o PPTX de prueba (máximo 20 MB).
4. Selecciona el número de preguntas y el tipo de evaluación.
5. Pulsa **Generar cuestionario con IA**.

La función comprueba la sesión del usuario, verifica que el material pertenezca a su biblioteca privada, descarga el archivo desde Storage y lo envía a OpenAI. Guarda después el cuestionario y las preguntas en las tablas existentes.

## Formatos y límites

Admite PDF, DOC/DOCX, PPT/PPTX, XLS/XLSX, CSV/TSV, TXT, Markdown, RTF, ODT/ODP, HTML, JSON, XML y archivos de imagen JPG/JPEG, PNG, WEBP y GIF no animado. El selector limita cada archivo a 20 MB y a cinco archivos por selección.

Los PDF pueden incluir texto e imágenes de página. En documentos de Word o PowerPoint, OpenAI extrae principalmente texto; las imágenes y gráficos incrustados en archivos que no sean PDF pueden no analizarse. Para conservar diagramas o gráficos, exporta esa presentación a PDF antes de subirla.

Los formatos de audio, vídeo, ZIP y otros no incluidos todavía requieren conversión o un módulo de transcripción/extracción adicional.

## Costes y privacidad

Cada generación consume cuota de la API de OpenAI y puede generar cargos. El modelo configurado en esta versión es `gpt-4o-mini`. El material se envía a OpenAI para procesarlo; no subas historias clínicas identificables ni datos personales de pacientes.
