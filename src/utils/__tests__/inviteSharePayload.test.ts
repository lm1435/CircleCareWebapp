import { buildInviteSharePayload } from '../inviteSharePayload';

describe('buildInviteSharePayload (mobile buildInviteShareContent parity)', () => {
  const URL_ = 'https://my.circlecare.app/invite/ABCD2345';

  it('POSITIVE: the link is its own item and the sentence keeps everything but the link', () => {
    expect(buildInviteSharePayload(`Join me on CircleCare to help coordinate care for Rosa. ${URL_}`, URL_)).toEqual({
      text: 'Join me on CircleCare to help coordinate care for Rosa.',
      url: URL_,
    });
  });

  it('POSITIVE: a locale-marked link (?lang=es) is lifted out whole', () => {
    const es = `${URL_}?lang=es`;
    expect(buildInviteSharePayload(`Te invito a CircleCare para coordinar juntos el cuidado de Rosa. ${es}`, es)).toEqual({
      text: 'Te invito a CircleCare para coordinar juntos el cuidado de Rosa.',
      url: es,
    });
  });

  it('NEGATIVE: no URL is left inside text, and no title is added (Safari/Android prepend it)', () => {
    const payload = buildInviteSharePayload(`J’ai configuré CircleCare. Rejoignez-moi ici : ${URL_}`, URL_);
    expect(payload.text).not.toMatch(/https?:\/\//);
    expect(payload.text).toBe('J’ai configuré CircleCare. Rejoignez-moi ici :');
    expect(payload).not.toHaveProperty('title');
  });

  it('NEGATIVE: a message that does not contain the link is not mangled', () => {
    expect(buildInviteSharePayload('Hello there.', URL_)).toEqual({ text: 'Hello there.', url: URL_ });
  });
});
