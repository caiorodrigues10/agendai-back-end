// Contrato de envio usado pelos módulos. As filas especializadas têm pontos de entrada próprios.
export { enqueueWhatsApp, type WhatsAppJobData } from './whatsappQueue';
export { enqueueEmail, type EmailJobData } from './emailQueue';
