# Contributing

Bug reports and small fixes are welcome.

This is a small project, so please open an issue before you write a large change. That saves you from building something we can't take.

## Report a bug

[Open an issue](https://github.com/kylaira/linecamp/issues/new/choose) and tell us what you did, what you expected and what happened. Remove passwords, tokens and private code first.

Found a security problem? [Report it privately](SECURITY.md).

## Send a fix

1. Follow the [development setup](docs/operations/00_development.md).
2. Keep the change to one thing.
3. Add a test that fails without your fix.
4. Run `vp run check` and the tests for the part you changed.
5. If people will notice the change, add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md). Say what they can do now, or what no longer goes wrong.
6. In the pull request, say what was wrong, what you changed and how you checked it. Add before and after pictures if the change is visible.

It is fine to use a coding agent. Read the result yourself before you send it. [AGENTS.md](AGENTS.md) has the rules agents follow in this repository.

By contributing, you confirm the work is yours to give. You keep the copyright. You give Kylaira LLC a permanent, worldwide, royalty-free right to use, change, share, sublicense and sell your work, under [LineCamp's license](LICENSE) or any other terms.

## Changes from upstream

LineCamp is a fork, and we bring in changes from [the original project](https://github.com/pingdotgg/t3code) from time to time. If your fix belongs there, sending it to them first helps both projects. Please do not send them LineCamp's bugs.
