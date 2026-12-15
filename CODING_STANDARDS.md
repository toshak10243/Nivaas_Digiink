# Coding standards

- Use two spaces for indentation, LF line endings, and a final newline.
- Format JavaScript, JSX, CSS, JSON, HTML, Markdown, and YAML with the pinned Prettier version: run `npm --prefix client run format` before committing and `npm --prefix client run format:check` to verify.
- Keep business calculations in named functions and use descriptive names for amounts, dates, and IDs. Keep money arithmetic in integer cents where practical.
- Group long modules into sections by responsibility. Add a short comment above a section or a non-obvious business rule; do not add comments that only repeat the code.
- Keep SQL and shell scripts consistently indented with two spaces. Prettier does not format these languages in this repository; review them manually.
- Put new tests beside the existing tests for the feature. Verify behavior after formatting, since formatting must not change behavior.
