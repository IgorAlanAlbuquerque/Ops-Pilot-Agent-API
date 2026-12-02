export function resolvePagesBasePath(
  isGitHubActions: boolean,
  repository: string | undefined,
): string {
  if (!isGitHubActions) {
    return '/';
  }

  const repositoryParts = repository?.split('/');
  if (
    repositoryParts === undefined ||
    repositoryParts.length !== 2 ||
    repositoryParts.some((part) => part.length === 0)
  ) {
    throw new Error('GITHUB_REPOSITORY must contain an owner and repository name.');
  }

  return `/${repositoryParts[1]}/`;
}
