[CmdletBinding()]
param([string] $Target = '.starlit-cache/v21')
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Force -Path $Target).FullName
$fixtures = @(
    @{ Name = 'filedoesitbetter.avi'; Uri = 'https://samples.ffmpeg.org/avi/filedoesitbetter.avi'; Sha256 = '992d6129731408e2c5555065a24981f8793feae084caadda9b00ea07a2284de1' }
    @{ Name = 'real.wmv'; Uri = 'https://samples.ffmpeg.org/asf-wmv/welcome3.wmv'; Sha256 = '4b8c8981d10877b4ba3f28b52b44f142c1ae0c502780fdc59113ace26bdfe99f' }
    @{ Name = 'Fujifilm-X-T4.RAF'; Uri = 'https://github.com/tellodaniel/revelraw-sample-raw-files/releases/download/v1/Fujifilm-X-T4.RAF'; Sha256 = '871836938ffa695f4c41765ddb107c2703ce755f7f3ced7e10f9e04746f1734e' }
    @{ Name = 'iphone_13_pro_max.HEIC'; Uri = 'https://raw.githubusercontent.com/ianare/exif-samples/f0462fcc42f7bad484fe637389b734612d97041f/heic/mobile/iphone_13_pro_max.HEIC'; Sha256 = 'e760c80eed310e4f27c092d5487693ca8e104e7cc01d25ba4828deb28f679676' }
    @{ Name = 'iphone_15_pro.heic'; Uri = 'https://raw.githubusercontent.com/photoprism/photoprism/815dae1839cc7de00e2c7f829e6972e1d76c66fe/assets/samples/iphone_15_pro.heic'; Sha256 = 'c68e438f92341da271a731a059113db9395366f4c2f78ead5ded64deba7de463' }
)
foreach ($fixture in $fixtures) {
    $file = Join-Path $dir $fixture.Name
    if (!(Test-Path -LiteralPath $file)) {
        Invoke-WebRequest -Uri $fixture.Uri -OutFile $file -TimeoutSec 120
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $fixture.Sha256) {
        throw "Sample checksum mismatch for $($fixture.Name)"
    }
}
$adaptive = Join-Path $dir 'iphone15-ios18.heic'
if (!(Test-Path -LiteralPath $adaptive)) {
    $zip = Join-Path $dir 'ios18-fixture.zip'
    Invoke-WebRequest 'https://github.com/user-attachments/files/15864812/IMG_1159.zip' -OutFile $zip -TimeoutSec 120
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $sample = @($archive.Entries | Where-Object Name -IEQ 'IMG_1159.HEIC')
        if ($sample.Count -ne 1) { throw 'Unexpected iOS 18 archive shape' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($sample[0], $adaptive)
    } finally {
        $archive.Dispose()
    }
}
if ((Get-FileHash -LiteralPath $adaptive).Hash -ne '4b887e6bc345191cbb9836602373b3ec454558ccc62d3518041e085117238fe0') {
    throw 'iOS 18 sample checksum mismatch'
}
Write-Output $dir
