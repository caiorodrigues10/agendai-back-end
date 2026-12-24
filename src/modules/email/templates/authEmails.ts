import { BRAND_NAME } from '@/config/brand';
import type { SendEmailInput } from '@/shared/container/providers/EmailProvider/IEmailProvider'
import { emailLayout } from './emailLayout'
import { getFrontendUrl } from '@/shared/constants/env'

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
}

/** Base pública da API: os links de e-mail abrem no aparelho de quem recebe. */
function apiUrl(path: string): string {
	const base = (
		process.env.PUBLIC_API_URL ||
		process.env.API_PUBLIC_URL ||
		process.env.BACKEND_URL ||
		// O Render define sozinho em todo web service.
		process.env.RENDER_EXTERNAL_URL ||
		// Em produção o front repassa /api/auth/* para a API.
		(process.env.NODE_ENV === 'production' ? getFrontendUrl() : 'http://localhost:3333')
	)
		.trim()
		.replace(/\/+$/, '')
		.replace(/\/api$/, '')
	return `${base}${path}`
}

export function buildVerifyEmail(input: {
	ownerName: string
	email: string
	token: string
}): SendEmailInput {
	const title = 'Verifique seu e-mail'
	// Link bate na API (redirect para /email-verificado no front)
	const verifyUrl = apiUrl(`/api/auth/verify-email?token=${encodeURIComponent(input.token)}`)
	const bodyHtml = `
    <p>Olá, <strong style="color:#171717;">${escapeHtml(input.ownerName.split(' ')[0])}</strong>!</p>
    <p>Clique no botão abaixo para verificar seu e-mail e ativar sua conta:</p>
  `
	const text = [title, `Acesse: ${verifyUrl}`].join('\n')

	return {
		to: input.email,
		subject: `Verifique seu e-mail — ${BRAND_NAME}`,
		html: emailLayout({
			title,
			bodyHtml,
			ctaLabel: 'Verificar e-mail',
			ctaUrl: verifyUrl,
		}),
		text,
		template: 'verify_email',
	}
}

export function buildForgotPasswordEmail(input: {
	email: string
	token: string
}): SendEmailInput {
	const title = 'Redefinição de senha'
	const resetUrl = `${getFrontendUrl()}/reset-password?token=${encodeURIComponent(input.token)}`
	return {
		to: input.email,
		subject: `Redefinir sua senha - ${BRAND_NAME}`,
		html: emailLayout({
			title,
			bodyHtml: '<p>Você solicitou a redefinição da sua senha. Este link expira em 1 hora.</p>',
			ctaLabel: 'Criar nova senha',
			ctaUrl: resetUrl,
		}),
		text: `Redefinição de senha\n\nAcesse: ${resetUrl}\n\nEste link expira em 1 hora. Se você não fez esta solicitação, ignore este e-mail.`,
		template: 'forgot_password',
	}
}
