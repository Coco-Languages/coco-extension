import React, { Component } from 'react';
import Game from './components/TicTac/Game'
import './App.css';
import WheaterLocation from './components/WeatherLocation/';
import LocationList from './components/LocationList';
import ForecastExtended from './components/ForecastExtended';
const cities = ['Puerto Quellon,CL','Ancud,CL','Buenos Aires,AR','Castro,CL','Osorno,CL'];



class App extends Component {

  //define el estado del componente APP en primera instancia
  constructor(){
    super();
    this.state = {city: null}
  }


  handleSelectedLocation = city =>{
    console.log("HandleSelectedLocation " + city);
    this.setState({city:city});
  }

  render() {
    return (
      <Game/>
    );
  }
}

export default App;
