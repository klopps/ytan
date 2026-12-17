<?php
/**
 * HTML layout of every YTAN mail (MailService::compose(), modelled on the
 * dailyTask project's mail layout). Table layout with inline styles only,
 * because mail clients ignore <style> blocks and modern CSS in various ways.
 * Classic Outlook (Word engine) ignores padding on <a> and margin on tables:
 * spacing sits on table cells, and the button is drawn there as a VML
 * roundrect (`<!--[if mso]>`). The logo is embedded as cid:logo
 * (MailService::buildMailer()) - SVG is not shown by most clients, a remote
 * image is blocked by many. Colours = the app's light theme (style.css:
 * --color-accent, --color-bg-page, --color-text).
 *
 * @var string $lang
 * @var string $subject
 * @var string $appName
 * @var bool $hasLogo
 * @var string $greeting
 * @var string[] $paragraphs
 * @var list<array{severity: string, label: string, text: string}> $items  [] = mail without a list (status mail only)
 * @var string $actionLabel  '' = mail without a button
 * @var string $actionUrl
 * @var string[] $notes
 * @var string $linkFallback
 * @var string $footer
 * @var string $imprintLabel
 * @var string $privacyLabel
 * @var string $appUrl
 */

$e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
$accent = '#60609f';
$text = '#2c2c3d';
$muted = '#666666';
$faint = '#8a8a99';
$line = '#e4e2ed';
$page = '#f3f4f8';
$font = "'Roboto Flex', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
$severityColors = ['error' => '#b3261e', 'warning' => '#8a5a00', 'info' => $accent];
$base = rtrim($appUrl, '/');
$hasAction = $actionLabel !== '' && $actionUrl !== '';
?>
<!DOCTYPE html>
<html lang="<?= $e($lang) ?>" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title><?= $e($subject) ?></title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<![endif]-->
</head>
<body style="margin:0;padding:0;background-color:<?= $page ?>;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:<?= $page ?>;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td align="center" style="background-color:#ffffff;border-radius:12px 12px 0 0;border-top:4px solid <?= $accent ?>;border-bottom:1px solid <?= $line ?>;padding:20px 28px 16px 28px;font-family:<?= $font ?>;">
<?php if ($hasLogo): ?>
<img src="cid:logo" width="125" height="90" alt="<?= $e($appName) ?>" style="display:block;border:0;width:125px;height:90px;">
<?php else: ?>
<span style="font-size:24px;font-weight:700;letter-spacing:6px;color:<?= $text ?>;"><?= $e($appName) ?></span>
<?php endif; ?>
</td></tr>
<tr><td style="background-color:#ffffff;border-radius:0 0 12px 12px;padding:24px 28px;font-family:<?= $font ?>;font-size:16px;line-height:1.55;color:<?= $text ?>;">
<p style="margin:0 0 16px 0;"><?= $e($greeting) ?></p>
<?php foreach ($paragraphs as $i => $paragraph): ?>
<p style="margin:0 0 <?= $i === array_key_last($paragraphs) ? '24' : '16' ?>px 0;"><?= $e($paragraph) ?></p>
<?php endforeach; ?>
<?php foreach ($items as $i => $item): ?>
<?php $itemColor = $severityColors[$item['severity']] ?? $muted; ?>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 0 <?= $i === array_key_last($items) ? '24' : '12' ?>px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-left:4px solid <?= $itemColor ?>;background-color:<?= $page ?>;padding:10px 14px;font-family:<?= $font ?>;font-size:15px;line-height:1.5;color:<?= $text ?>;word-break:break-word;"><strong style="color:<?= $itemColor ?>;"><?= $e($item['label']) ?></strong><br><?= $e($item['text']) ?></td></tr></table>
</td></tr></table>
<?php endforeach; ?>
<?php if ($hasAction): ?>
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 0 24px 0;">
<!--[if mso]>
<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="<?= $e($actionUrl) ?>" style="height:46px;v-text-anchor:middle;width:<?= max(160, 24 + 10 * mb_strlen($actionLabel)) ?>px;" arcsize="18%" stroke="f" fillcolor="<?= $accent ?>">
<w:anchorlock/>
<center style="color:#ffffff;font-family:Segoe UI, Arial, sans-serif;font-size:16px;font-weight:bold;"><?= $e($actionLabel) ?></center>
</v:roundrect>
<![endif]-->
<!--[if !mso]><!-->
<a href="<?= $e($actionUrl) ?>" target="_blank" style="display:inline-block;background-color:<?= $accent ?>;padding:12px 24px;font-family:<?= $font ?>;font-size:16px;font-weight:600;line-height:22px;color:#ffffff;text-decoration:none;border-radius:8px;"><?= $e($actionLabel) ?></a>
<!--<![endif]-->
</td></tr></table>
<?php endif; ?>
<?php foreach ($notes as $note): ?>
<p style="margin:0 0 12px 0;font-size:14px;color:<?= $muted ?>;"><?= $e($note) ?></p>
<?php endforeach; ?>
<?php if ($hasAction): ?>
<p style="margin:20px 0 0 0;padding-top:16px;border-top:1px solid <?= $line ?>;font-size:13px;color:<?= $faint ?>;"><?= $e($linkFallback) ?><br>
<a href="<?= $e($actionUrl) ?>" target="_blank" style="color:<?= $accent ?>;word-break:break-all;"><?= $e($actionUrl) ?></a></p>
<?php endif; ?>
</td></tr>
<tr><td align="center" style="padding:16px 8px 0 8px;font-family:<?= $font ?>;font-size:12px;line-height:1.5;color:<?= $faint ?>;">
<?= $e($footer) ?>
<?php if ($base !== ''): ?>
<br><a href="<?= $e($base) ?>" style="color:<?= $faint ?>;"><?= $e($appName) ?></a> &middot; <a href="<?= $e($base . '/legal/imprint') ?>" style="color:<?= $faint ?>;"><?= $e($imprintLabel) ?></a> &middot; <a href="<?= $e($base . '/legal/privacy') ?>" style="color:<?= $faint ?>;"><?= $e($privacyLabel) ?></a>
<?php endif; ?>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
