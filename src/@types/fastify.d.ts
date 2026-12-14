import "fastify";

declare module "fastify" {
  interface FastifyRequest {
    correlationId: string;
    idempotencyKey?: string;
    /** true quando a request usa um JWT de impersonation (30min). */
    impersonated?: boolean;
    /** Administrador que iniciou o acesso temporário. */
    impersonatedBy?: string;
    user?: {
      id: string;
      role: string;
      identityId?: string;
      sessionId?: string;
      barbershopId?: string;
      cpf?: string;
      permissions?: string[];
      /** Id da `UserSession` do token atual (claim `sid`); ausente em tokens antigos. */
      sid?: string;
    };
  }
}
