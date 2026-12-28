import type { ai as en } from './ai.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «ai». Mismas claves que en `ai.en.ts` (el compilador y la prueba de paridad lo exigen). */
export const ai: Catalog<typeof en> = {
  'costNote.local': 'local',
  'costNote.opencode': 'incluido en tu plan OpenCode Go',
  'defaultExplanation': 'Regla sintetizada mediante modelo de inteligencia artificial.',
  'defaultRuleName': 'Regla IA',
  'error.invalidResponse': 'respuesta no válida',
  'error.invalidRule': 'Regla no válida.',
  'error.modelList': 'No se pudo cargar la lista de modelos del proveedor. Prueba la conexión en Ajustes › Conexiones.',
  'error.noJson': 'el modelo no ha devuelto una regla en JSON; vuelve a intentarlo o prueba otro modelo',
  'error.noProvider': 'No hay ningún proveedor de IA configurado. Conecta Claude, Gemini, OpenRouter, Ollama u OpenAI en Ajustes › Conexiones para generar automatizaciones.',
  'error.noUrl': 'El proveedor {provider} no tiene URL configurada. Configúralo en Ajustes › Conexiones.',
  'error.providerFailed': 'El proveedor {provider} no pudo procesar la solicitud: {why}. Comprueba la conexión y la clave en Ajustes › Conexiones.',
  'error.timeout': '{model}ha tardado más de {seconds} s en responder',
  'error.unknown': 'error desconocido',
  'note.disabledPhysical': '\n\nMueve dispositivos o contenedores: queda desactivada. Revísala y actívala tú.',
  'note.disabledProblems': '\n\n⚠️ Queda desactivada hasta corregir: {problems}',
  'ref.containerMissing': 'El contenedor «{name}» no existe.',
  'ref.deviceMissing': 'El dispositivo «{id}» no existe en Home Assistant.',
  'ref.diskMissing': 'El disco «{mount}» no existe.',
  'ref.unsupported': '«{name}» no admite la acción «{action}»{withValue}.',
  'ref.unsupportedButton': '«{name}» no admite la acción «{action}» del botón «{label}».',
  'ref.withValue': ' con el valor {value}',
};
