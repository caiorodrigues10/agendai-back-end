import { prisma } from "@/libs/prismaClient";

export const submitContactMessageRepository = {
  createAdminNotificationForNotification({
    title,
    message,
    inputName,
    inputEmail,
    inputPhone,
    input,
  }: {
    title: string;
    message: string;
    inputName: string;
    inputEmail: string;
    inputPhone: string | undefined;
    input: {
      name: string;
      email: string;
      message: string;
      topic: "planos" | "suporte" | "parceria" | "outro";
      phone?: string | undefined;
    };
  }) {
    return prisma.adminNotification.create({
      data: {
        type: "CONTACT_MESSAGE",
        title: title.slice(0, 200),
        message,
        metadata: JSON.stringify({
          name: inputName,
          email: inputEmail,
          phone: inputPhone ?? null,
          topic: input.topic,
        }),
      },
    });
  },
};
