/// <reference types="vitest/globals" />

/**
 * Fila da divulgação — garante UM relógio por campanha e que o "retomar"
 * realmente religue o relógio.
 *
 * O BullMQ ignora `queue.add` quando o jobId já existe (job ativo/aguardando/
 * atrasado/concluído). O job da campanha pausada CONCLUI (o tick devolve
 * "done") e continua ocupando o id por removeOnComplete.age — sem liberar o
 * id, o resume religaria a campanha sem relógio (nada seria enviado).
 */

const mockAdd = vi.fn();
const mockGetJob = vi.fn();
const mockRemove = vi.fn();
const mockGetState = vi.fn();

vi.mock("bullmq", () => ({
  Queue: class {
    add(...argumentos: unknown[]) {
      return mockAdd(...argumentos);
    }
    getJob(...argumentos: unknown[]) {
      return mockGetJob(...argumentos);
    }
  },
}));

vi.mock("./redisConnection", () => ({
  getRedisConnection: () => ({}),
}));

vi.mock("./outreachWorker", () => ({
  ensureOutreachWorker: vi.fn(async () => undefined),
}));

import { enqueueOutreachCampaign, outreachJobId } from "./outreachQueue";

const CAMPANHA = "campanha-uuid-123";

function jobExistente(state: string) {
  return {
    getState: mockGetState.mockResolvedValue(state),
    remove: mockRemove.mockResolvedValue(undefined),
  };
}

describe("outreachQueue — relógio por campanha", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // o guard de VITEST aborta o enqueue em unit tests; aqui queremos exercitá-lo
    vi.stubEnv("VITEST", "");
    mockGetJob.mockResolvedValue(null);
    mockAdd.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("cria o job do relógio quando não há job anterior", async () => {
    await enqueueOutreachCampaign(CAMPANHA, 5_000);

    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith(
      "outreach-tick",
      expect.objectContaining({ campaignId: CAMPANHA }),
      expect.objectContaining({ jobId: outreachJobId(CAMPANHA), delay: 5_000 })
    );
  });

  it("libera o id quando o job anterior já concluiu (campanha pausada) e religa", async () => {
    mockGetJob.mockResolvedValue(jobExistente("completed"));

    await enqueueOutreachCampaign(CAMPANHA, 5_000);

    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it("libera o id quando o job anterior falhou", async () => {
    mockGetJob.mockResolvedValue(jobExistente("failed"));

    await enqueueOutreachCampaign(CAMPANHA);

    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it("não duplica o relógio quando o job ainda está atrasado", async () => {
    mockGetJob.mockResolvedValue(jobExistente("delayed"));

    await enqueueOutreachCampaign(CAMPANHA);

    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("aguarda o tick em curso e religa se ele tiver concluído", async () => {
    mockGetState
      .mockResolvedValueOnce("active")
      .mockResolvedValueOnce("completed");
    mockGetJob.mockImplementation(async () => jobExistente("active"));

    await enqueueOutreachCampaign(CAMPANHA);

    expect(mockRemove).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });
});
