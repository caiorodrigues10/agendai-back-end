# Primeiro acesso administrativo em produção

Login solicitado: `admin@admin.com`. Este usuário pertence à tabela `users` do
AgendAI; não é um usuário do Supabase Auth nem uma role do PostgreSQL.

Após publicar o código com `scripts/bootstrap-admin.cjs`, o comando estará
disponível também na imagem Docker de produção. No Shell do serviço Render:

```sh
npm run admin:bootstrap
```

Esse comando só consulta o banco configurado em `DATABASE_URL`. Confira o host
exibido e o resultado: `would-create` indica que a conta ainda não existe;
`already-exists` indica um administrador ativo existente, sem alterar sua senha.

Para criar, defina uma senha nova no ambiente secreto do operador (12 caracteres
ou mais, máximo 72 bytes UTF-8). Não envie a senha pelo chat nem a coloque no Git.
Também pode usar uma variável temporária apenas no Shell:

```sh
read -r -s -p 'Nova senha administrativa: ' BOOTSTRAP_ADMIN_PASSWORD
echo
export BOOTSTRAP_ADMIN_PASSWORD
npm run admin:bootstrap -- --apply
unset BOOTSTRAP_ADMIN_PASSWORD
```

O comando precisa retornar `created` para confirmar a criação. Ele verifica o
usuário, as permissões e o hash antes do commit. Erros na verificação revertem a
transação. Se o e-mail já pertencer a outra conta, o comando aborta; não promove
usuários existentes, não troca senhas e não reativa contas.

Acesse `/login` no frontend e use `admin@admin.com` com a senha definida. O login
continua passando pela proteção reCAPTCHA. Como esse endereço não é uma caixa
postal sob seu controle, recuperação por e-mail pode não funcionar; mantenha
acesso administrativo ao ambiente para recuperação por procedimento controlado.

Remova a variável secreta do Render após a operação, caso tenha sido cadastrada
no painel. Não execute a seed completa nem altere migrations já aplicadas para
criar esse usuário.
