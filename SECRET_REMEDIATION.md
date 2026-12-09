# Remediação dos alertas de segredos

## Situação identificada

O CI examina o histórico completo com Gitleaks **v8.24.3**. Os sete alertas
originais correspondem a seis ocorrências no `.env` histórico e uma senha de
fixture QA. Excluir o arquivo no commit atual não apaga seus commits antigos.

O `.env` já não é rastreado. O fixture QA exige `SEED_QA_OWNER_PASSWORD` e
`SEED_QA_EMPLOYEE_PASSWORD`, sem senha padrão, e recusa valores vazios.
Nenhuma credencial real pode ser adicionada a `.gitleaksignore` ou a baselines.

## Rotação nos serviços

Antes de encerrar o incidente, revogar/substituir os valores expostos e atualizar
os ambientes que os utilizam. Registrar a conclusão sem copiar os valores aqui.

| Variável | Ação necessária |
| --- | --- |
| `ASAAS_WEBHOOK_TOKEN` | Definir novo token no webhook do Asaas e atualizar o mesmo valor no backend; verificar a entrega autenticada dos eventos. |
| `EVOLUTION_API_KEY` | Substituir a chave na instância Evolution e nos consumidores; verificar a autenticação com a nova chave. |
| `ZAPI_CLIENT_TOKEN` | Rotacionar no provedor e atualizar consumidores; verificar que o valor anterior foi invalidado. |
| `ZAPI_INSTANCE_ID` | Revisar o identificador exposto e as credenciais da instância com a Z-API; não assumir que o identificador é uma chave rotacionável. |
| Senhas de fixture QA | Se o fixture antigo foi utilizado, redefinir as senhas dessas contas no ambiente correspondente. Não executar seeds destrutivos em produção. |

O administrador criado pela migration `20261023210000_bootstrap_master_admin`
também precisa ter sua senha temporária substituída. Não alterar o SQL de uma
migration aplicada. Ao realizar a troca administrativa, revogar todas as sessões
com `revokeAllSessionsForUser` (inclui sinalização no Redis) e invalidar refresh
tokens; alterar apenas o hash não encerra os access tokens já emitidos.

Sem acesso autenticado aos provedores e ao ambiente publicado, **a rotação
permanece pendente**, mesmo que uma cópia limpa passe no scanner.

## Limpeza coordenada do histórico

1. Suspender temporariamente novos pushes e inventariar branches, tags e PRs.
2. Criar um clone mirror isolado. Preservar os clones existentes até verificar a
   cópia limpa; eles ainda contêm os segredos e não devem ser publicados.
3. Com `git-filter-repo` **2.47.0**, remover `.env` de todos os refs e substituir
   os valores históricos expostos onde tiverem sido copiados para outros arquivos.
   Carregar esses valores em memória, sem imprimi-los ou versionar um mapa com
   credenciais. Substituir também o literal da senha antiga de QA.
4. Verificar os arquivos atuais, todos os refs e o conteúdo das migrations.
   A limpeza pode mudar os hashes Git, mas deve preservar os arquivos SQL.
5. Validar a cópia limpa com Gitleaks v8.24.3 e regras padrão habilitadas, sem
   baseline. Testar também que um segredo novo nos testes/CI continua detectável.
6. Antes da publicação, confirmar a substituição do histórico remoto. Atualizar
   apenas os refs inventariados, com `--force-with-lease` para cada SHA esperado;
   abortar se outro colaborador tiver publicado mudanças.
7. Colaboradores devem fazer um novo clone ou migrar cuidadosamente seus commits
   locais. Um merge/push do histórico antigo pode reintroduzir os segredos.
8. Os refs de PR são somente leitura no GitHub. Avaliar forks, caches, artefatos
   e necessidade de solicitar a remoção dos dados ao suporte do GitHub.

## Prevenção e validação

`.gitleaks.toml` mantém as regras padrão. As exceções só aceitam valores
sintéticos exatos **e** o caminho de teste/CI previsto. Um novo segredo no mesmo
arquivo continua sendo detectado. A regra `private-environment-file` também
recusa arquivos de ambiente privados versionados. Exemplos e fixtures sintéticos
`.env.example`, `.env.test` e `.env.pentest.example` continuam permitidos.

`.dockerignore` exclui ambientes privados, chaves e dumps do contexto de build;
isso evita enviá-los até mesmo ao estágio intermediário do Docker.

Comando equivalente ao CI, no clone limpo:

```sh
docker run --rm -v "$PWD:/repo:ro" zricethezav/gitleaks:v8.24.3 \
  detect --source=/repo --redact=100 --no-banner --log-opts="--all"
```

Para inspecionar os arquivos atuais, exportar `HEAD` para uma pasta temporária e
executar `gitleaks dir` nela. Não varrer os `.env` privados locais nem publicar
relatórios contendo valores reais; usar sempre redação completa.

Referências oficiais: [Gitleaks v8.24.3](https://github.com/gitleaks/gitleaks/blob/v8.24.3/README.md),
[remoção de dados sensíveis no GitHub](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository),
[git-filter-repo](https://github.com/newren/git-filter-repo).
