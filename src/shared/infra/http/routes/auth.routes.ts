import { FastifyInstance } from "fastify";
import { LoginController, validateLogin } from "@/modules/auth/useCases/login/LoginController";
import { RefreshController, validateRefresh } from "@/modules/auth/useCases/refresh/RefreshController";
import { MeController, mePreHandler } from "@/modules/auth/useCases/me/MeController";
import { RegisterController, validateRegister } from "@/modules/auth/useCases/register/RegisterController";
import { CheckCpfController, validateCheckCpf } from "@/modules/auth/useCases/checkCpf/CheckCpfController";
import { RegisterGoogleController, validateRegisterWithGoogle } from "@/modules/auth/useCases/registerGoogle/RegisterGoogleController";
import { VerifyEmailController } from "@/modules/auth/controllers/VerifyEmailController";
import { GoogleLoginController, validateGoogleLogin } from "@/modules/auth/useCases/googleLogin/GoogleLoginController";
import {
  PhoneLoginController,
  validatePhoneSendCode,
  validatePhoneVerify,
} from "@/modules/auth/useCases/phoneLogin/PhoneLoginController";
import { LogoutController } from "@/modules/auth/useCases/logout/LogoutController";
import { SwitchAccountController, validateSwitchAccount } from "@/modules/auth/useCases/switchAccount/SwitchAccountController";
import { ForgotPasswordController, validateForgotPassword } from "@/modules/auth/useCases/forgotPassword/ForgotPasswordController";
import {
  ForgotPasswordWhatsAppController,
  validateConfirmWhatsAppCode,
  validateForgotPasswordWhatsApp,
  validateRecoveryNumbers,
} from "@/modules/auth/useCases/forgotPasswordWhatsApp/ForgotPasswordWhatsAppController";
import { ResetPasswordController, validateResetPassword } from "@/modules/auth/useCases/resetPassword/ResetPasswordController";
import { AcceptOwnerInviteController, validateAcceptOwnerInvite } from "@/modules/auth/useCases/acceptInvite/AcceptOwnerInviteController";
import { VerifyWhatsAppController } from "@/modules/auth/useCases/verifyWhatsApp/VerifyWhatsAppController";
import { ResendVerificationEmailController } from "@/modules/auth/useCases/resendVerification/ResendVerificationEmailController";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { verifyRecaptcha } from "@/shared/infra/http/middlewares/verifyRecaptcha";
import { resetByEmail, resetByIp } from "@/shared/services/bruteForceProtection";
import { validateSchema } from "@/shared/infra/http/middlewares/validateSchema";
import { AuthSessionController } from "@/modules/auth/useCases/sessions/AuthSessionController";
import {
  authRevokeOthersSchema,
  authRevokeSessionSchema,
  sessionIdParamsSchema,
} from "@/modules/auth/schemas/authSchemas";
import { authRateLimit, refreshRateLimit } from "@/shared/infra/http/authRateLimit";

export async function authRoutes(app: FastifyInstance) {
  const login = new LoginController();
  const refresh = new RefreshController();
  const me = new MeController();
  const register = new RegisterController();
  const checkCpf = new CheckCpfController();
  const registerGoogle = new RegisterGoogleController();
  const verifyEmail = new VerifyEmailController();
  const googleLogin = new GoogleLoginController();
  const logout = new LogoutController();
  const switchAccount = new SwitchAccountController();
  const forgotPassword = new ForgotPasswordController();
  const resetPassword = new ResetPasswordController();
  const acceptOwnerInvite = new AcceptOwnerInviteController();
  const resendVerification = new ResendVerificationEmailController();
  const authSessions = new AuthSessionController();
  const verifyWhatsApp = new VerifyWhatsAppController();

  app.post("/auth/login", { ...authRateLimit, preHandler: [validateLogin, verifyRecaptcha] }, login.handle.bind(login));
  app.post("/auth/register", { ...authRateLimit, preHandler: [validateRegister, verifyRecaptcha] }, register.handle.bind(register));
  app.post("/auth/register-google", { ...authRateLimit, preHandler: [validateRegisterWithGoogle, verifyRecaptcha] }, registerGoogle.handle.bind(registerGoogle));
  // Checagem leve de unicidade do CPF para o front (etapa 1 do cadastro).
  // Rate limit + resposta genérica ({ available }) evitam enumerar contas.
  app.get("/auth/check-cpf", { ...authRateLimit, preHandler: [validateCheckCpf] }, checkCpf.handle.bind(checkCpf));
  // Refresh tem teto próprio (mais alto, por sessão): ver `refreshRateLimit`.
  app.post("/auth/refresh", { ...refreshRateLimit, preHandler: [validateRefresh] }, refresh.handle.bind(refresh));
  app.get("/auth/me", { preHandler: [mePreHandler] }, me.handle.bind(me));
  app.get("/auth/verify-email", {
    config: { rateLimit: { max: 5, timeWindow: "5 minutes" } },
  }, (req, reply) => verifyEmail.handle(req, reply));
  app.post("/auth/google", { ...authRateLimit, preHandler: [validateGoogleLogin] }, googleLogin.handle.bind(googleLogin));

  const phoneLogin = new PhoneLoginController();
  app.post("/auth/phone/send-code", {
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
    preHandler: [validatePhoneSendCode, verifyRecaptcha],
  }, phoneLogin.sendCode.bind(phoneLogin));
  app.post("/auth/phone/verify", {
    config: { rateLimit: { max: 15, timeWindow: "1 hour" } },
    preHandler: [validatePhoneVerify],
  }, phoneLogin.verify.bind(phoneLogin));

  app.post("/auth/forgot-password", {
    config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
    preHandler: [validateForgotPassword, verifyRecaptcha],
  }, forgotPassword.handle.bind(forgotPassword));

  const forgotWhatsApp = new ForgotPasswordWhatsAppController();
  app.post("/auth/forgot-password/whatsapp/numbers", {
    config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
    preHandler: [validateRecoveryNumbers, verifyRecaptcha],
  }, forgotWhatsApp.numbers.bind(forgotWhatsApp));
  app.post("/auth/forgot-password/whatsapp", {
    config: { rateLimit: { max: 3, timeWindow: "1 hour" } },
    preHandler: [validateForgotPasswordWhatsApp, verifyRecaptcha],
  }, forgotWhatsApp.request.bind(forgotWhatsApp));
  app.post("/auth/forgot-password/whatsapp/confirm", {
    config: { rateLimit: { max: 10, timeWindow: "1 hour" } },
    preHandler: [validateConfirmWhatsAppCode],
  }, forgotWhatsApp.confirm.bind(forgotWhatsApp));

  app.post("/auth/reset-password", {
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
    preHandler: [validateResetPassword],
  }, resetPassword.handle.bind(resetPassword));

  // Convite de dono de salão — público (link do e-mail), uso único, sem recaptcha.
  app.post("/auth/accept-invite", {
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
    preHandler: [validateAcceptOwnerInvite],
  }, acceptOwnerInvite.handle.bind(acceptOwnerInvite));

  app.post("/auth/logout", { preHandler: [authenticate, setRlsContext] }, logout.handle.bind(logout));
  app.post("/auth/revoke-all-sessions", { preHandler: [authenticate, setRlsContext] }, logout.revokeAllSessions.bind(logout));

  // Sessões ("meus dispositivos") — só as do próprio usuário.
  app.get("/auth/sessions", { preHandler: [authenticate, setRlsContext] }, authSessions.list.bind(authSessions));
  app.post(
    "/auth/sessions/revoke-others",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      preHandler: [
        authenticate,
        setRlsContext,
        validateSchema(authRevokeOthersSchema, "body"),
      ],
    },
    authSessions.revokeOthers.bind(authSessions),
  );
  app.delete("/auth/sessions/:id", {
    preHandler: [
      authenticate,
      setRlsContext,
      validateSchema(sessionIdParamsSchema, "params"),
      validateSchema(authRevokeSessionSchema, "body"),
    ],
  }, authSessions.revoke.bind(authSessions));

  app.post("/auth/resend-verification", {
    config: { rateLimit: { max: 3, timeWindow: "10 minutes" } },
    preHandler: [authenticate, setRlsContext],
  }, resendVerification.handle.bind(resendVerification));

  app.get("/auth/verify-whatsapp/numbers", {
    preHandler: [authenticate, setRlsContext],
  }, verifyWhatsApp.numbers.bind(verifyWhatsApp));
  app.post("/auth/verify-whatsapp/send", {
    config: { rateLimit: { max: 3, timeWindow: "10 minutes" } },
    preHandler: [authenticate, setRlsContext],
  }, verifyWhatsApp.send.bind(verifyWhatsApp));
  app.post("/auth/verify-whatsapp/confirm", {
    config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
    preHandler: [authenticate, setRlsContext],
  }, verifyWhatsApp.confirm.bind(verifyWhatsApp));

  // Contas salvas — NÃO requer autenticação (acesso via cookie saved_refresh)
  app.post("/auth/switch-account", { ...authRateLimit, preHandler: [validateSwitchAccount] }, switchAccount.handle.bind(switchAccount));
  app.post("/auth/forget-account", { ...authRateLimit, preHandler: [validateSwitchAccount] }, logout.forgetAccount.bind(logout));

  // ─── DEV ONLY: reset de rate limit ─────────────────────────────────────────
  // Só funciona quando NODE_ENV !== "production". Protegido por checagem dupla:
  // (1) rota só é registrada em dev, (2) handler verifica NODE_ENV internamente.
  if (process.env.NODE_ENV !== "production") {
    app.post("/dev/reset-rate-limit", async (request, reply) => {
      const { email, ip } = request.body as { email?: string; ip?: string };

      if (!email && !ip) {
        return reply.status(400).send({
          success: false,
          message: "Informe pelo menos um dos campos: email, ip",
        });
      }

      if (email) await resetByEmail(email);
      if (ip) await resetByIp(ip);

      return reply.status(200).send({
        success: true,
        message: `Rate limit resetado${email ? ` para email ${email}` : ""}${ip ? ` e IP ${ip}` : ""}`,
      });
    });
  }
}
