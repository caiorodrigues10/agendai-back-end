# NFS-e do AgendAI

## Antes de iniciar

A API usa PostgreSQL, Redis e a chave de criptografia já existente. Não troque INTEGRATION_ENCRYPTION_KEY sem migrar os dados cifrados. Em processo único use PROCESS_ROLE=all. Em processos separados mantenha api, worker e scheduler ativos, com o mesmo banco, Redis e segredos. O worker fiscal consulta a tabela fiscal_tasks a cada 15 segundos. O scheduler reconcilia retornos a cada cinco minutos.

Variáveis adicionais do backend

- NOTAAS_ORG_API_KEY com projects:read para verificar o cadastro e o ambiente, projects:write para criar projetos, api_keys:manage para criar as chaves e certificates:write para enviar o A1. Nunca envie o token de organização ao frontend.
- NOTAAS_WEBHOOK_SECRET deve coincidir com o segredo de assinatura configurado para POST /api/webhooks/notaas.
- NOTAAS_CERTIFICATE_PROJECTS é o mapa legado de UUID do salão para UUID do projeto. Para emitir, vincule o projeto no banco pelo comando abaixo. Usar só o mapa ou uma chave informada manualmente não habilita a emissão.
- NOTAAS_UNIT_COST_CENTS é opcional. Estima o custo variável multiplicando o valor em centavos pela quantidade de notas reais de produção autorizadas ou canceladas, criadas nos últimos 30 dias com ambiente registrado. Não representa uma fatura do fornecedor.

## Preparação

Na pasta agendai-back-end, com o banco escolhido e o .env configurado, use PowerShell 7.2 ou posterior. Feche processos Node desse repositório que estejam usando a DLL do Prisma antes de reinstalar. Revise todas as migrações pendentes antes de aplicar em produção.

```powershell
npm ci
npx prisma generate
npx prisma migrate status
npm run build
npm run prisma:migrate:prod
node --env-file=.env dist/shared/infra/http/server.js
```

Na pasta agendai, em outro terminal, rode npm ci e npm run dev. O frontend precisa apontar para a mesma API.

## Homologação

1. Em /app/invoices, abra Configurações, cadastre o CNPJ, município, inscrição, regime, código nacional (4 a 6 dígitos), ISS e código municipal opcional (3 dígitos). Valide os parâmetros com a contabilidade. Deixe as automações desativadas.
2. Para empresa nova, um administrador com acesso completo abre /master/fiscal e confirma a criação de um projeto de homologação com o IBGE de sete dígitos. A chave é criada no projeto e salva cifrada. Confira as exigências do município na Notaas antes de emitir.
3. Para projeto existente, use o comando vincular abaixo com o mesmo ambiente configurado nos dois sistemas. Ele cria uma nova chave de projeto e desativa a emissão automática. Não revoga chaves antigas. Se a criação do projeto ou da chave for interrompida, verifique os projetos e chaves na Notaas antes de repetir. Nunca crie outro projeto para contornar uma divergência.
4. Teste a conexão. Confira o projeto, o CNPJ, o ambiente e o resultado de dryRun. Reenvie certificados legados uma vez. O A1 precisa pertencer ao mesmo CNPJ e ter chave privada correspondente. A Notaas recebe o arquivo e a senha no upload para projeto real. O AgendAI salva os dados cifrados após o aceite. Em conflito de gravação local confira também o estado remoto.
5. Emitir em homologação requer autorização do titular. Faça uma emissão de teste, acompanhe o status, confira os documentos disponíveis e o cancelamento. Alguns municípios apenas validam em homologação. Não trate essa resposta como aprovação para produção.
6. Só após homologação e revisão contábil ajuste o ambiente do projeto na Notaas e na tela do salão. Teste novamente antes de liberar a operação. Nunca altere o ambiente com notas pendentes.

O script solicita token de acesso e senha do A1 com entrada mascarada. Para master admin informe -SalaoId em cada comando. Para backend remoto use -Api https://SEU-BACKEND.

```powershell
./scripts/notaas-fiscal.ps1 -Acao vincular -SalaoId UUID_SALAO -ProjetoId UUID_PROJETO -Ibge 3550308
./scripts/notaas-fiscal.ps1 -Acao testar
./scripts/notaas-fiscal.ps1 -Acao certificado -Certificado "C:/certificados/empresa.pfx"
./scripts/notaas-fiscal.ps1 -Acao codigo-municipal -Codigo "001"
./scripts/notaas-fiscal.ps1 -Acao xml-cancelamento -NotaId UUID_NOTA
```

## Operação e limites

- A emissão manual usa Idempotency-Key. Reuse a mesma chave para a mesma operação. Para deduplicação entre solicitações com chaves diferentes, informe o agendamento concluído e o valor final. O cancelamento confirmado libera a operação. Reemita uma nota com erro na própria nota.
- A emissão automática é opcional e usa o pagamento registrado na conclusão de agendamentos com dinheiro, Pix ou cartão. Não consulta uma adquirente. Não cobre venda de produtos, comanda, fila avulsa, fiado ou pacote. Combos e tributação divergente exigem revisão manual. O agendamento não possui e-mail do tomador. A emissão automática usa consumidor final.
- Cada serviço pode ter sua tributação. Serviços com tributação divergente não são combinados. O sistema não divide automaticamente a operação. Informe a competência quando necessário.
- Em produção, o envio automático de PDF depende de e-mail na nota ou de telefone no agendamento, e dos provedores de envio configurados. Verifique o destinatário. Alertas de A1 consultam o vencimento local e o e-mail verificado do dono nas janelas de 30 e 7 dias. A renovação exige novo A1.
- As tarefas recuperam falhas transitórias com até cinco tentativas. Uma queda entre o envio externo e a confirmação no banco pode repetir uma entrega. Em caso de falha de emissão, consulte a referência na Notaas antes de reenviar. A área administrativa mostra erros, atrasos e falhas de entrega. Confira os logs do worker pelo identificador da tarefa.
- O ZIP usa o mês de emissão, cancelamento ou criação da nota ainda sem emissão, em Brasília. A prévia lista até mil registros e o ZIP até cinco mil. O ZIP traz dois CSVs, XMLs disponíveis e lista de falhas de emissão quando houver. Verifique a coluna do XML de cancelamento. Revise documentos legados sem ambiente gravado antes de enviar ao contador. O compartilhamento do ZIP é manual.
- O módulo trata NFS-e. Não emite NF-e ou NFC-e de mercadorias. As rotas legadas /barbershops/:barbershopId/fiscal/nfe geram registros internos simulados e não devem ser usadas para emissão oficial. Substituição fiscal específica por município não está implementada.
- Referências oficiais [Notaas Org API](https://docs.notaas.com.br/org-api) e [NFS-e](https://docs.notaas.com.br/endpoints).
