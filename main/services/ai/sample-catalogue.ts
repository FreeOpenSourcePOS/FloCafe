import { parseAiModelList } from './models';

const row = (
  id: string,
  name: string,
  context: number,
  prompt: string,
  completion: string,
  input: string[],
  params: string[],
  output: string[] = ['text'],
) => ({
  id,
  name,
  context_length: context,
  pricing: { prompt, completion },
  architecture: { input_modalities: input, output_modalities: output },
  supported_parameters: params,
});

/** Offline sample served in demo mode and for mock providers; same shape as OpenRouter's list. */
export const sampleAiCatalogue = () =>
  parseAiModelList('openrouter', {
    data: [
      row('flo-demo', 'Flo Demo', 128000, '0', '0', ['text', 'image'], ['tools']),
      row('demo/swift-mini', 'Swift Mini', 64000, '0.0000002', '0.0000006', ['text'], ['tools']),
      row(
        'demo/vision-plus',
        'Vision Plus',
        200000,
        '0.000003',
        '0.000012',
        ['text', 'image'],
        ['tools', 'structured_outputs'],
      ),
      row('demo/plain-talk', 'Plain Talk', 16000, '0.0000001', '0.0000002', ['text'], []),
      row('demo/flo-image', 'Flo Image', 4000, '0', '0', ['text', 'image'], [], ['image']),
    ],
  });
