# Invoke the study CLI directly. Client discovery and pinning live in the client connectors.
$ErrorActionPreference = 'Stop'
$node = Get-Command -Name node.exe -CommandType Application -ErrorAction Stop |
    Select-Object -First 1
$entry = Join-Path -Path $PSScriptRoot -ChildPath 'study.mjs'
& $node.Source $entry @args
exit $LASTEXITCODE
