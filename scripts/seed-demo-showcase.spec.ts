import { describe, expect, it } from "vitest";
import { parseDemoShowcaseArgs } from "./seed-demo-showcase";

describe("seed-demo-showcase — parser do CLI", () => {
  it("usa seed como modo padrão", () => {
    expect(parseDemoShowcaseArgs([])).toMatchObject({
      mode: "seed",
      confirm: false,
      list: false,
      refresh: false,
    });
  });

  it("interpreta verify, purge e refresh", () => {
    expect(parseDemoShowcaseArgs(["--verify"]).mode).toBe("verify");
    expect(parseDemoShowcaseArgs(["--purge"]).mode).toBe("purge");
    expect(parseDemoShowcaseArgs(["--purge", "--confirm"])).toMatchObject({
      mode: "purge",
      confirm: true,
    });
    expect(parseDemoShowcaseArgs(["--refresh"])).toMatchObject({
      mode: "seed",
      refresh: true,
    });
  });

  it("interpreta o filtro e as opções de paths", () => {
    expect(parseDemoShowcaseArgs(["--only=barbearia"])).toMatchObject({
      only: "barbearia",
    });
    expect(parseDemoShowcaseArgs(["--materials=/tmp/materiais", "--output=/tmp/saida"]))
      .toMatchObject({
        materials: "/tmp/materiais",
        output: "/tmp/saida",
      });
    expect(parseDemoShowcaseArgs(["--api=http://127.0.0.1:3333/api"]).api).toBe(
      "http://127.0.0.1:3333/api",
    );
    expect(parseDemoShowcaseArgs(["--examples=/tmp/exemplos"])).toMatchObject({
      mode: "seed",
      examples: "/tmp/exemplos",
    });
  });

  it("interpreta --images e o alias --media no seed e no verify", () => {
    expect(parseDemoShowcaseArgs(["--images=/tmp/midia"])).toMatchObject({
      mode: "seed",
      media: "/tmp/midia",
    });
    expect(parseDemoShowcaseArgs(["--media=/tmp/midia"])).toMatchObject({
      mode: "seed",
      media: "/tmp/midia",
    });
    expect(parseDemoShowcaseArgs(["--verify", "--images=/tmp/midia"])).toMatchObject({
      mode: "verify",
      media: "/tmp/midia",
    });
    expect(parseDemoShowcaseArgs(["--verify", "--media=/tmp/midia"])).toMatchObject({
      mode: "verify",
      media: "/tmp/midia",
    });
  });

  it("interpreta a troca isolada de logo/capa", () => {
    expect(parseDemoShowcaseArgs(["--swap-images=barbearia"])).toMatchObject({
      mode: "seed",
      imageMode: "swap",
      imageBusinessId: "barbearia",
    });
    expect(
      parseDemoShowcaseArgs([
        "--replace-images=barbearia",
        "--logo=/tmp/logo.png",
        "--banner=/tmp/banner.png",
      ]),
    ).toMatchObject({
      mode: "seed",
      imageMode: "replace",
      imageBusinessId: "barbearia",
      logoSource: "/tmp/logo.png",
      bannerSource: "/tmp/banner.png",
    });
  });

  it("rejeita combinações ambiguas ou incompatíveis", () => {
    expect(() => parseDemoShowcaseArgs(["--verify", "--purge"])).toThrow(
      /incompatíveis/u,
    );
    expect(() => parseDemoShowcaseArgs(["--swap-images=a", "--replace-images=b"])).toThrow(
      /incompatíveis/u,
    );
    expect(() => parseDemoShowcaseArgs(["--replace-images=barbearia"])).toThrow(
      /exige --logo/u,
    );
    expect(() => parseDemoShowcaseArgs(["--logo=/tmp/logo.png"])).toThrow(
      /exige --replace-images/u,
    );
    expect(() =>
      parseDemoShowcaseArgs(["--swap-images=a", "--images=/tmp/midia"]),
    ).toThrow(/não pode ser combinado/u);
    expect(() => parseDemoShowcaseArgs(["--refresh", "--verify"])).toThrow(
      /--refresh/u,
    );
    expect(() => parseDemoShowcaseArgs(["--swap-images=a", "--only=b"])).toThrow(
      /--only/u,
    );
    expect(() => parseDemoShowcaseArgs(["--confirm"])).toThrow(/--confirm/u);
  });

  it("rejeita opções vazias e argumentos desconhecidos", () => {
    expect(() => parseDemoShowcaseArgs(["--only="])).toThrow(/--only/u);
    expect(() => parseDemoShowcaseArgs(["--swap-images="])).toThrow(/--swap-images/u);
    expect(() => parseDemoShowcaseArgs(["--replace-images="])).toThrow(/--replace-images/u);
    expect(() => parseDemoShowcaseArgs(["--images="])).toThrow(/--images/u);
    expect(() => parseDemoShowcaseArgs(["--examples="])).toThrow(/--examples/u);
    expect(() => parseDemoShowcaseArgs(["--examples=/tmp/exemplos", "--verify"])).toThrow(
      /--examples/u,
    );
    expect(() => parseDemoShowcaseArgs(["--examples=/tmp/exemplos", "--purge"])).toThrow(
      /--examples/u,
    );
    expect(() => parseDemoShowcaseArgs(["--media="])).toThrow(/--media/u);
    expect(() => parseDemoShowcaseArgs(["--purge", "--media=/tmp/midia"])).toThrow(/--media/u);
    expect(() => parseDemoShowcaseArgs(["--purge", "--images=/tmp/midia"])).toThrow(/--media/u);
    expect(() =>
      parseDemoShowcaseArgs(["--images=/tmp/a", "--media=/tmp/b"]),
    ).toThrow(/mesmo diretório/u);
    expect(() => parseDemoShowcaseArgs(["--desconhecido"])).toThrow(
      /Argumento desconhecido/u,
    );
  });
});
