# Contributing

Thanks for helping. Bug reports, ideas, documentation and code are all welcome.

## Report a bug or suggest a feature

[Open an issue](https://github.com/greenSyntax/embed-code-editor/issues/new/choose). For bugs, the board, your operating system and the text from the Output tab help the most.

## Where help is most useful

- **Windows and Linux.** There is code for both, but nobody has tested it. Trying the app there and reporting what breaks is a big help.
- **Boards.** Code suggestions have been tested only with Arduino Uno, and uploading and the Serial Monitor only with a simulated one. Reports for ESP32, ESP8266 and Raspberry Pi Pico are welcome.
- **Planned features.** They are listed in the [README](README.md#planned).

For anything larger than a small fix, open an issue first, so we can agree on the approach before you spend time on it.

## Set up

Follow [Run it](README.md#run-it) in the README. Then read [ARCHITECTURE.md](ARCHITECTURE.md) to see how the parts work together.

## Make a change

1. Fork the repository and create a branch.
2. Make the change, matching the style of the code around it.
3. Add a test. The tests drive the real app, and must not need the internet or a connected board.
4. Run `npm test`. App windows open and close while it runs.
5. Open a pull request that says what changed and why. Add a screenshot if the interface changed.

The same tests run on every pull request.

If you use an AI agent, point it to [CLAUDE.md](CLAUDE.md), and check its work before you send it.

## License

By contributing, you agree that your work is licensed under [GPL-3.0](LICENSE), like the rest of the project.
