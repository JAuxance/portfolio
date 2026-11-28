// The language Balise was asked to speak, given in the address by shim.js.
document.documentElement.lang = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'fr';
