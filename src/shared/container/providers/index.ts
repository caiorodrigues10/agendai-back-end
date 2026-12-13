import { container } from "tsyringe";
import { IHashProvider }    from "./HashProvider/IHashProvider";
import { BcryptHashProvider } from "./HashProvider/implementations/BcryptHashProvider";
import { IDateProvider }    from "./DateProvider/IDateProvider";
import { DayjsDateProvider } from "./DateProvider/implementations/DayjsDateProvider";
import { IStorageProvider } from "./StorageProvider/IStorageProvider";
import { IPrivateImageStorage } from "./StorageProvider/IPrivateImageStorage";
import { GcsStorageProvider } from "./StorageProvider/implementations/GcsStorageProvider";
import { CloudinaryStorageProvider } from "./StorageProvider/implementations/CloudinaryStorageProvider";
import { FallbackStorageProvider } from "./StorageProvider/implementations/FallbackStorageProvider";
import { IEmailProvider } from "./EmailProvider/IEmailProvider";
import { ResendEmailProvider } from "./EmailProvider/implementations/ResendEmailProvider";
import { IWeatherProvider } from "./WeatherProvider/IWeatherProvider";
import { CachedWeatherProvider } from "./WeatherProvider/implementations/CachedWeatherProvider";
import { IOutreachWhatsAppProvider } from "./OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { EvolutionOutreachWhatsAppProvider } from "./OutreachWhatsAppProvider/implementations/EvolutionOutreachWhatsAppProvider";

container.registerSingleton<IHashProvider>   ("HashProvider",    BcryptHashProvider);
container.registerSingleton<IDateProvider>   ("DateProvider",    DayjsDateProvider);
container.registerSingleton("GcsStorageProvider", GcsStorageProvider);
container.registerSingleton("CloudinaryStorageProvider", CloudinaryStorageProvider);
container.registerSingleton<IStorageProvider>("StorageProvider", FallbackStorageProvider);
// Imagens (logo, capa, avatar, produtos, posts) usam Cloudinary explícito (sem fallback GCS).
container.registerSingleton<IStorageProvider>("ImageStorageProvider", CloudinaryStorageProvider);
// Mídia de cliente (imagens de referência): o MESMO provider Cloudinary, exposto
// pelo port estreito `IPrivateImageStorage` (upload `authenticated` + URL
// assinada com expiração). Os testes trocam só a implementação do port.
container.registerSingleton<IPrivateImageStorage>("ReferenceImageStorage", CloudinaryStorageProvider);
container.registerSingleton<IEmailProvider>  ("EmailProvider",   ResendEmailProvider);
container.registerSingleton<IWeatherProvider>("WeatherProvider",  CachedWeatherProvider);
// Divulgação da plataforma: instância Evolution DEDICADA (separada da plataforma e da IA).
container.registerSingleton<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider", EvolutionOutreachWhatsAppProvider);
