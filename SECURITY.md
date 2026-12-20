# Security Policy

## Supported versions

Only the latest release of keifu-mcp receives security fixes. This is a small, dependency-free library maintained by one person, so fixes land in a new release rather than as backports.

## Reporting a vulnerability

Please report security issues privately through GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. That keeps the details between you and the maintainer until a fix is out.

Please do not open a public issue for a security problem.

When you report, it helps to include:

- What you found and where (file, function, or input)
- A minimal example that shows the problem, if you have one
- What you expected to happen instead

## What to expect

- An acknowledgement within about a week. This project is maintained in spare time, so replies can be slow, but every report is read.
- If the report is valid, a fix in the next release and a note in the release notes. Credit is given unless you would rather stay anonymous.
- If it is not a security issue, an explanation of why, and the conversation can move to a public issue.

## Scope

keifu-mcp runs entirely on the user's machine and has no server component, no accounts, and no telemetry. Reports about the library code itself are in scope. Issues in applications that embed it belong to those applications, though a heads-up is still welcome.

---

# セキュリティポリシー

## サポート対象

セキュリティ修正は keifu-mcp の最新リリースにのみ入ります。依存ゼロの小さなライブラリを一人で保守しているため、修正は旧版への移植ではなく新しいリリースとして出します。

## 脆弱性の報告

セキュリティの問題は、GitHub の非公開報告（private vulnerability reporting）で知らせてください。このリポジトリの **Security** タブから **Report a vulnerability** を選ぶと、修正が出るまで内容は報告者と保守者の間だけに留まります。

セキュリティの問題を公開 Issue に書かないでください。

報告の際は、次の情報があると助かります。

- 何を、どこで見つけたか（ファイル、関数、入力など）
- 問題を示す最小の例（あれば）
- 本来どうなるべきだったか

## 対応の目安

- 1週間ほどで受領の返事をします。余暇の保守のため返信は遅れることがありますが、報告はすべて読みます。
- 妥当な報告であれば、次のリリースで修正し、リリースノートに記します。匿名を希望しない限り、報告者として名前を載せます。
- セキュリティの問題でない場合は、その理由を説明し、話は公開 Issue へ移せます。

## 対象範囲

keifu-mcp は利用者の機械の中だけで動き、サーバー、アカウント、テレメトリのいずれも持ちません。対象はライブラリ本体のコードです。これを組み込んだアプリケーション側の問題はそのアプリケーションの担当ですが、知らせてもらえるのは歓迎します。
