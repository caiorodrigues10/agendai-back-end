#requires -Version 7.2
param(
    [Parameter(Mandatory)][ValidateSet("certificado", "codigo-municipal", "xml-cancelamento","vincular","testar")]
    [string]$Acao,
    [uri]$Api = "http://127.0.0.1:3333",
    [guid]$SalaoId,
    [guid]$ProjetoId,
    [string]$Ibge,
    [string]$Certificado,
    [string]$Codigo,
    [guid]$NotaId,
    [string]$Saida
)

$ErrorActionPreference = "Stop"
if ($Api.Scheme -ne "https" -and -not ($Api.Scheme -eq "http" -and $Api.IsLoopback)) {
    throw "Use HTTPS para uma API remota."
}
if ($Api.AbsolutePath -ne "/" -or $Api.Query -or $Api.Fragment -or $Api.UserInfo) {
    throw "Informe só a origem do backend em -Api, sem caminhos ou credenciais."
}
$apiBase = $Api.AbsoluteUri.TrimEnd("/")
$temSalao = $null -ne $SalaoId -and $SalaoId -ne [guid]::Empty
$escopo = if ($temSalao) { "?barbershopId=$SalaoId" } else { "" }
$token = Read-Host "Access token do AgendAI" -MaskInput
$headers = @{ Authorization = "Bearer $token" }

switch ($Acao) {
    "vincular" {
        if (-not $temSalao -or -not $ProjetoId -or $ProjetoId -eq [guid]::Empty -or $Ibge -notmatch '^\d{7}$') { throw "Informe -SalaoId, -ProjetoId e -Ibge (7 dígitos)." }
        $payload = @{ municipalityCode = $Ibge; existingProjectId = $ProjetoId }
        $resultado = Invoke-RestMethod -Uri "$apiBase/api/invoices/provision$escopo" -Method Post -Headers $headers -MaximumRedirection 0 `
            -ContentType "application/json" -Body ($payload | ConvertTo-Json -Compress)
        $resultado.data | Select-Object projectId
    }
    "testar" {
        $resultado = Invoke-RestMethod -Uri "$apiBase/api/invoices/fiscal-settings/test-connection$escopo" -Method Post -Headers $headers -MaximumRedirection 0
        $resultado.data | Select-Object ok, message
    }
    "certificado" {
        if (-not $Certificado -or -not (Test-Path -LiteralPath $Certificado -PathType Leaf)) {
            throw "Informe um arquivo existente com -Certificado."
        }
        $arquivo = Get-Item -LiteralPath $Certificado
        $senhaPfx = Read-Host "Senha do certificado A1" -MaskInput
        $resultado = Invoke-RestMethod -Uri "$apiBase/api/invoices/fiscal-settings/certificate$escopo" `
            -Headers $headers -Method Post -MaximumRedirection 0 -Form @{ file = $arquivo; password = $senhaPfx }
        $resultado.data | Select-Object provider, certificateUploaded, certificateExpiresAt
    }
    "codigo-municipal" {
        if ($Codigo -notmatch "^\d{3}$") { throw "Informe o código municipal com -Codigo." }
        $url = "$apiBase/api/invoices/fiscal-settings$escopo"
        $dados = (Invoke-RestMethod -Uri $url -Headers $headers -MaximumRedirection 0).data
        if (-not $dados.cnpj) { throw "Cadastre a configuração fiscal antes de definir o código municipal." }
        $campos = @("legalName", "cnpj", "municipalRegistration", "taxRegime", "serviceCode", "issRate", "city", "state")
        $payload = @{ municipalServiceCode = $Codigo }
        foreach ($campo in $campos) { $payload[$campo] = $dados.$campo }
        $resultado = Invoke-RestMethod -Uri $url -Method Put -Headers $headers -MaximumRedirection 0 `
            -ContentType "application/json" -Body ($payload | ConvertTo-Json -Compress)
        $resultado.data | Select-Object serviceCode, municipalServiceCode
    }
    "xml-cancelamento" {
        if ($null -eq $NotaId -or $NotaId -eq [guid]::Empty) { throw "Informe o UUID interno da nota com -NotaId." }
        if (-not $Saida) { $Saida = "nfse-$NotaId-cancelamento.xml" }
        if (Test-Path -LiteralPath $Saida) { throw "O arquivo de saída já existe. Defina outro caminho com -Saida." }
        $query = if ($temSalao) { "?type=cancel&barbershopId=$SalaoId" } else { "?type=cancel" }
        $xml = Invoke-WebRequest -Uri "$apiBase/api/invoices/$NotaId/xml$query" -Headers $headers -MaximumRedirection 0
        if (($xml.Headers["Content-Type"] -join ",") -notlike "application/xml*") { throw "A API não devolveu um XML." }
        New-Item -ItemType File -Path $Saida -Value $xml.Content | Select-Object FullName
    }
}
