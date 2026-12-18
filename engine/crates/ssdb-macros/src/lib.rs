//! Instrument public data operations without measuring their nested calls.
use proc_macro::TokenStream;
use quote::quote;
use syn::{ImplItemFn, parse_macro_input, parse_quote};

/// The catalog name and read-only flag are passed to Core::measure.
#[proc_macro_attribute]
pub fn operation(args: TokenStream, input: TokenStream) -> TokenStream {
    let mut method = parse_macro_input!(input as ImplItemFn);
    let params = parse_macro_input!(args as syn::ExprTuple);
    let body = method.block;
    method.block = parse_quote!({ self.measure(#params, async #body).await });
    quote!(#method).into()
}
