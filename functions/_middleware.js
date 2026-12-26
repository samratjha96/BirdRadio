export async function onRequest(context) {
    const url = new URL(context.request.url);
    if (url.hostname === 'bird-radio.pages.dev') {
        const target = `https://birdradio.vasukiworks.com${url.pathname}${url.search}`;
        return Response.redirect(target, 301);
    }
    return context.next();
}
