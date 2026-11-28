# Arena CLI Contract

The arena accepts these strategy values with `--strategies`:

```text
react
plan-and-execute
reflect:react
reflect:plan-and-execute
```

Example:

```powershell
npm run arena -- --input "Summarize firing alerts" --strategies reflect:react
```

Multiple strategies remain comma-separated. Reflection selections are opt-in;
the existing default strategy selection is unchanged. The arena prints the
same result shape for each selection, including its ordered trace and metrics.
