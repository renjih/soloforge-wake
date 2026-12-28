# Select the installed desktop CLI for this invocation only. Older npm/standalone
# copies can report a valid login and still offer a retired model catalog.
$ErrorActionPreference = 'Stop'
$originalPath = $env:Path
$exitCode = 1
try {
    $package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop |
        Sort-Object -Property Version -Descending | Select-Object -First 1
    if ($package) {
        $cli = Join-Path -Path $package.InstallLocation -ChildPath 'app\resources\codex.exe'
        if (Test-Path -LiteralPath $cli -PathType Leaf) {
            $env:Path = (Split-Path -Parent $cli) + ';' + $originalPath
        }
    }
    $node = Get-Command -Name node.exe -CommandType Application -ErrorAction Stop |
        Select-Object -First 1
    $entry = Join-Path -Path $PSScriptRoot -ChildPath 'study.mjs'
    & $node.Source $entry @args
    $exitCode = $LASTEXITCODE
}
finally {
    $env:Path = $originalPath
}
exit $exitCode
