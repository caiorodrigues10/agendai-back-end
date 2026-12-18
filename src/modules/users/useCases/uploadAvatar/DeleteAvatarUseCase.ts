import { deleteAvatarRepository } from "@/modules/users/infra/persistence/deleteAvatarRepository";
import { inject, injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { IStorageProvider } from "@/shared/container/providers/StorageProvider/IStorageProvider";
import { IUserRepository } from "../../repositories/IUserRepository";
import { deleteImageAsset } from "@/shared/utils/imageAssetDeletion";

@injectable()
export class DeleteAvatarUseCase {
  constructor(
    @inject("UserRepository")
    private userRepository: IUserRepository,
    @inject("ImageStorageProvider")
    private imageStorageProvider: IStorageProvider,
    @inject("StorageProvider")
    private legacyStorageProvider: IStorageProvider
  ) {}

  async execute(
    userId: string,
    requestingUser: { id: string; role: string; barbershopId?: string }
  ): Promise<void> {
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      requestingUser.role !== "OWNER" &&
      requestingUser.id !== userId
    ) {
      throw new AppError("Acesso negado: você só pode alterar sua própria foto", 403);
    }

    const user = await this.userRepository.findById(userId);
    if (!user) {
      throw new AppError("Usuário não encontrado", 404);
    }

    if (!user.avatarUrl) {
      throw new AppError("Este usuário não possui foto cadastrada", 404);
    }

    await deleteImageAsset({
      imageProvider: this.imageStorageProvider,
      legacyProvider: this.legacyStorageProvider,
      publicUrl: user.avatarUrl,
      context: "DeleteAvatar",
    });

    await deleteAvatarRepository.updateUser(userId);
  }
}
