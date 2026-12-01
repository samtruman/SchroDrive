import { afterEach, describe, expect, test } from 'bun:test';
import { config } from '../../../src/core/config';
import { registry } from '../../../src/providers/registry';

const originalProviders = [...config.providers];

afterEach(() => {
  config.providers = [...originalProviders];
});

describe('ProviderRegistry active provider selection', () => {
  test('does not append configured providers excluded by PROVIDERS', () => {
    const primary = {
      id: 'registry-test-primary',
      displayName: 'Registry test primary',
      isConfigured: () => true,
    };
    const excluded = {
      id: 'registry-test-excluded',
      displayName: 'Registry test excluded',
      isConfigured: () => true,
    };

    registry.register(primary as any);
    registry.register(excluded as any);
    config.providers = [primary.id];

    expect(registry.ordered().map(provider => provider.id)).toEqual([primary.id]);
  });

  test('treats a provider response without an ID as a failed add', async () => {
    const provider = {
      id: 'registry-test-empty-id',
      displayName: 'Registry test empty ID',
      isConfigured: () => true,
      addMagnet: async () => ({ id: '' }),
    };

    registry.register(provider as any);
    config.providers = [provider.id];

    const { results } = await registry.addMagnetWithStrategy('magnet:?xt=urn:btih:registry-test', 'Registry test');
    expect(results).toEqual([
      {
        provider: provider.id,
        success: false,
        error: 'Registry test empty ID returned no provider ID',
      },
    ]);
  });
});
